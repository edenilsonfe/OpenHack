// Read the ELF dynamic export table and declared dependencies of the fixed input.
//@category OpenHack
import ghidra.app.util.headless.HeadlessScript;
import ghidra.app.decompiler.DecompInterface;
import ghidra.app.decompiler.DecompileResults;
import ghidra.program.model.address.Address;
import ghidra.program.model.listing.Function;
import ghidra.program.model.listing.FunctionIterator;
import ghidra.program.model.listing.Instruction;
import ghidra.program.model.listing.InstructionIterator;
import ghidra.program.model.symbol.FlowType;
import java.util.HashSet;
import java.util.PriorityQueue;
import ghidra.program.model.pcode.*;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import ghidra.app.util.bin.FileByteProvider;
import ghidra.app.util.bin.format.elf.ElfHeader;
import ghidra.app.util.bin.format.elf.ElfSymbol;
import ghidra.app.util.bin.format.elf.ElfSymbolTable;
import java.nio.file.AccessMode;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.util.Set;
import java.util.TreeSet;
import java.util.stream.Collectors;

public class MobileInventory extends HeadlessScript {
    private static String array(Set<String> names) {
        // Only identifiers validated below enter the output.
        return names.stream().map(name -> "\"" + name + "\"").collect(Collectors.joining(",", "[", "]"));
    }

    // Only lift the scalar return of one basic block. The ordinary decompiler
    // output and address space never cross the process boundary.
    private static class Expression {
        final List<String> tokens = new ArrayList<>();
        int used = 0;
        int visits = 0;

        boolean emit(Varnode node) {
            if (++visits > 48 || node == null || node.getSize() != 4) return false;
            if (node.isConstant()) {
                tokens.add(Integer.toString((int) node.getOffset()));
                return true;
            }
            if (node.isInput() && node.getHigh() instanceof HighParam) {
                int slot = ((HighParam) node.getHigh()).getSlot();
                if (slot < 0 || slot > 3 || !node.isRegister()) return false;
                used |= 1 << slot;
                tokens.add("\"p" + slot + "\"");
                return true;
            }
            PcodeOp op = node.getDef();
            if (op == null) return false;
            if (op.getOpcode() == PcodeOp.COPY) return emit(op.getInput(0));
            if (op.getOpcode() == PcodeOp.INT_LEFT) {
                // A fixed left shift has the same 32-bit projection as a
                // multiplication by a power of two. Variable shifts stay out.
                Varnode distance = op.getInput(1);
                if (!distance.isConstant() || distance.getOffset() < 0 ||
                        distance.getOffset() > 31 || !emit(op.getInput(0))) return false;
                tokens.add(Integer.toString(1 << (int) distance.getOffset()));
                tokens.add("\"mul\"");
                return true;
            }
            String operation;
            switch (op.getOpcode()) {
                case PcodeOp.INT_ADD: operation = "add"; break;
                case PcodeOp.INT_SUB: operation = "sub"; break;
                case PcodeOp.INT_MULT: operation = "mul"; break;
                default: return false;
            }
            if (!emit(op.getInput(0)) || !emit(op.getInput(1))) return false;
            tokens.add("\"" + operation + "\"");
            return true;
        }

        String lift(HighFunction high) {
            if (high == null || high.getBasicBlocks().size() != 1) return null;
            int params = high.getFunctionPrototype().getNumParams();
            if (params > 4) return null;
            Varnode value = null;
            for (Iterator<PcodeOp> it = high.getBasicBlocks().get(0).getIterator(); it.hasNext();) {
                PcodeOp op = it.next();
                switch (op.getOpcode()) {
                    case PcodeOp.RETURN:
                        if (value != null || op.getNumInputs() != 2) return null;
                        value = op.getInput(1);
                        break;
                    case PcodeOp.COPY:
                    case PcodeOp.INT_ADD:
                    case PcodeOp.INT_SUB:
                    case PcodeOp.INT_MULT:
                    case PcodeOp.INT_LEFT:
                        if (op.getOutput() == null || op.getOutput().isAddress()) return null;
                        break;
                    default: return null;
                }
            }
            if (value == null) return null;
            // AArch64 may widen a small immediate to the full return register.
            // Report only its representable signed 32-bit value, never a pointer.
            if (value.getSize() == 8 && params == 0 && value.getDef() != null
                    && value.getDef().getOpcode() == PcodeOp.COPY) {
                Varnode imm = value.getDef().getInput(0);
                if (!imm.isConstant() || imm.getOffset() < 0 || imm.getOffset() > Integer.MAX_VALUE) return null;
                tokens.add(Long.toString(imm.getOffset()));
            } else if (!emit(value)) return null;
            if (used != (1 << params) - 1 || tokens.size() > 31) return null;
            return "[" + String.join(",", tokens) + "]";
        }
    }

    private static Varnode stripCopies(Varnode value) {
        for (int i = 0; i < 8 && value != null && value.getDef() != null; i++) {
            PcodeOp op = value.getDef();
            if (op.getOpcode() != PcodeOp.COPY && op.getOpcode() != PcodeOp.CAST) break;
            if (op.getInput(0).getSize() != value.getSize()) return null;
            value = op.getInput(0);
        }
        return value;
    }

    // Model a getter over an input object. Keep only the width of a single
    // scalar field. Never read an address, retain an offset or infer field names.
    private static String fieldRead(HighFunction high) {
        if (high.getFunctionPrototype().getNumParams() != 1) return null;
        Varnode result = null;
        int reads = 0;
        for (Iterator<PcodeOp> it = high.getBasicBlocks().get(0).getIterator(); it.hasNext();) {
            PcodeOp op = it.next();
            switch (op.getOpcode()) {
                case PcodeOp.RETURN:
                    if (result != null || op.getNumInputs() != 2) return null;
                    result = stripCopies(op.getInput(1));
                    break;
                case PcodeOp.LOAD:
                    if (++reads != 1) return null;
                    break;
                case PcodeOp.CAST:
                case PcodeOp.COPY:
                case PcodeOp.INT_ADD:
                case PcodeOp.PTRSUB:
                case PcodeOp.INT_ZEXT:
                case PcodeOp.INT_SEXT:
                    break;
                default: return null;
            }
        }
        if (reads != 1 || result == null || result.getDef() == null) return null;
        int extension = result.getDef().getOpcode();
        if (extension == PcodeOp.INT_SEXT || extension == PcodeOp.INT_ZEXT) {
            result = stripCopies(result.getDef().getInput(0));
            if (result == null || result.getDef() == null) return null;
            if (extension == PcodeOp.INT_SEXT && result.getSize() != 4) return null;
            if (extension == PcodeOp.INT_ZEXT && result.getSize() != 1) return null;
        }
        if (result.getSize() != 1 && result.getSize() != 4) return null;
        if (result.getDef().getOpcode() != PcodeOp.LOAD) return null;
        Varnode pointer = stripCopies(result.getDef().getInput(1));
        if (pointer == null || pointer.getDef() == null) return null;
        PcodeOp add = pointer.getDef();
        if (add.getOpcode() != PcodeOp.INT_ADD && add.getOpcode() != PcodeOp.PTRSUB) return null;
        Varnode base = stripCopies(add.getInput(0)), delta = add.getInput(1);
        if (!delta.isConstant() || delta.getOffset() < 1 || delta.getOffset() > 65535) return null;
        if (base == null || !base.isRegister() || !base.isInput() || !(base.getHigh() instanceof HighParam)
                || ((HighParam) base.getHigh()).getSlot() != 0) return null;
        return result.getSize() == 1 ? "u8" : "i32";
    }

    private String recover(DecompInterface decompiler, Address start, long bytes) throws Exception {
        if (getInstructionAt(start) == null && !disassemble(start)) return null;
        Function f = getFunctionAt(start);
        if (f == null) f = createFunction(start, null);
        if (f == null || f.isExternal() || f.isThunk()) return null;
        DecompileResults result = decompiler.decompileFunction(f, 2, monitor);
        if (!result.decompileCompleted()) return null;
        HighFunction high = result.getHighFunction();
        if (high == null || high.getBasicBlocks().size() != 1) return null;
        Address end = start.add(bytes - 1);
        if (!high.getBasicBlocks().get(0).getStart().equals(start)
                || high.getBasicBlocks().get(0).getStop().compareTo(end) > 0) return null;
        String code = new Expression().lift(high);
        if (code != null) return ",\"i32\":" + code;
        String field = fieldRead(high);
        return field == null ? null : ",\"field\":\"" + field + "\"";
    }

    private static class Candidate {
        final String name;
        final long entry, size;
        final boolean internal;
        Candidate(String name, long entry, long size, boolean internal) {
            this.name = name;
            this.entry = entry;
            this.size = size;
            this.internal = internal;
        }
    }

    private static final Comparator<Candidate> BY_SIZE = Comparator
        .comparingLong((Candidate c) -> c.size > 0 ? c.size : Long.MAX_VALUE)
        .thenComparing(c -> c.name);

    private long straightLineSize(Function f) {
        long size = f.getBody().getNumAddresses();
        if (size <= 0 || size > 192 || f.getBody().getNumAddressRanges() != 1
                || !f.getBody().getMinAddress().equals(f.getEntryPoint())) return 0;
        // A single RET, branch stub or thunk must not crowd out actual leaf bodies.
        InstructionIterator it = currentProgram.getListing().getInstructions(f.getBody(), true);
        int count = 0;
        while (it.hasNext()) {
            FlowType flow = it.next().getFlowType();
            count++;
            if (flow.isCall() || flow.isJump()) return 0;
            if (flow.isTerminal()) return !it.hasNext() && count > 1 ? size : 0;
        }
        return 0;
    }

    // Keep only direct calls to identified, unique exports. No indirect
    // guesses, JVM invocation, input strings or new addresses in this list.
    private String calls(Candidate item, long base, Map<Long, String> known) {
        if (item.internal) return "";
        Address start = currentProgram.getImageBase().add(item.entry - base);
        Function f = currentProgram.getFunctionManager().getFunctionAt(start);
        if (f == null || f.isExternal() || f.getBody().getNumAddresses() > 8192) return "";
        InstructionIterator it = currentProgram.getListing().getInstructions(f.getBody(), true);
        Set<String> calls = new TreeSet<>();
        int remaining = 512;
        while (it.hasNext() && remaining-- > 0 && calls.size() < 12) {
            Instruction instruction = it.next();
            if (!instruction.getFlowType().isCall() || instruction.getFlowType().isComputed()) continue;
            for (Address target : instruction.getFlows()) {
                if (!target.isMemoryAddress() || !target.getAddressSpace().equals(start.getAddressSpace())) continue;
                Function dest = currentProgram.getFunctionManager().getFunctionAt(target);
                if (dest != null && dest.isThunk()) {
                    Function stub = dest.getThunkedFunction(false);
                    if (stub != null && !stub.isExternal()) target = stub.getEntryPoint();
                }
                String name = known.get(target.subtract(currentProgram.getImageBase()) + base);
                if (name != null && !name.isEmpty()) calls.add(name);
            }
        }
        return calls.isEmpty() ? "" : ",\"calls\":" + array(calls);
    }

    private String functions(Map<String, ElfSymbol> symbols, Set<String> exports, Set<String> data,
                             long base, int omitted, boolean discover) throws Exception {
        List<Candidate> candidates = new ArrayList<>();
        Set<Long> exported = new HashSet<>();
        for (Map.Entry<String, ElfSymbol> item : symbols.entrySet()) {
            ElfSymbol symbol = item.getValue();
            exported.add(symbol.getValue());
            candidates.add(new Candidate(item.getKey(), symbol.getValue(), symbol.getSize(), false));
        }
        candidates.sort(BY_SIZE);
        boolean limited = omitted > 0 || candidates.size() > 512 || (discover && analysisTimeoutOccurred());
        if (candidates.size() > 512) candidates.subList(512, candidates.size()).clear();
        Map<Long,String> byEntry = new TreeMap<>();
        for (Candidate f : candidates) byEntry.merge(f.entry,f.name,(left,right) -> "");
        int internalCount = 0;
        if (discover) {
            // Do not infer managed names from addresses or publish Ghidra's
            // auto-generated names as ELF exports. Only retain bounded metadata.
            PriorityQueue<Candidate> internal = new PriorityQueue<>(BY_SIZE.reversed());
            FunctionIterator it = currentProgram.getFunctionManager().getFunctions(true);
            while (it.hasNext()) {
                monitor.checkCancelled();
                Function f = it.next();
                if (f.isExternal() || f.isThunk()) continue;
                Address addr = f.getEntryPoint();
                if (!addr.isMemoryAddress() || getMemoryBlock(addr) == null || !getMemoryBlock(addr).isExecute()) continue;
                long offset = addr.subtract(currentProgram.getImageBase()) + base;
                String name = "FUN_" + Long.toHexString(offset);
                if (exported.contains(offset) || exports.contains(name)) continue;
                internalCount++;
                long size = straightLineSize(f);
                internal.add(new Candidate(name, offset, size, true));
                if (internal.size() > 4096) { internal.poll(); limited = true; }
            }
            List<Candidate> sorted = new ArrayList<>(internal);
            sorted.sort(BY_SIZE);
            candidates.addAll(sorted);
        }

        List<String> rows = new ArrayList<>(), lifted = new ArrayList<>(), pending = new ArrayList<>();
        DecompInterface decompiler = new DecompInterface();
        long deadline = System.nanoTime() + 45_000_000_000L;
        int publicAttempts = 0, privateAttempts = 0;
        boolean opened = false;
        try {
            decompiler.toggleCCode(false);
            for (Candidate item : candidates) {
                monitor.checkCancelled();
                String code = null;
                if (item.size > 0 && item.size <= 192) {
                    if ((!item.internal && publicAttempts >= 128)
                            || System.nanoTime() >= deadline) limited = true;
                    else {
                        if (item.internal) privateAttempts++; else publicAttempts++;
                        try {
                            Address start = currentProgram.getImageBase().add(item.entry - base);
                            if (getMemoryBlock(start) != null && getMemoryBlock(start).isExecute()) {
                                if (!opened) opened = decompiler.openProgram(currentProgram);
                                if (opened) code = recover(decompiler, start, item.size);
                                else limited = true;
                            }
                        } catch (Exception ignored) {
                            monitor.checkCancelled();
                            limited = true;
                        }
                    }
                }
                List<String> target = !item.internal ? rows : code != null ? lifted : pending;
                String references = "";
                if (discover && !item.internal) {
                    try { references = calls(item, base, byEntry); }
                    catch (RuntimeException malformed) { limited = true; }
                }
                target.add("{\"name\":\"" + item.name + "\",\"entry\":\"0x" +
                    Long.toHexString(item.entry) + "\"" + (item.internal ? ",\"internal\":true" : "")
                    + references + (code == null ? "" : code) + "}");
            }
        } finally {
            decompiler.dispose();
        }
        // Keep useful results from the whole bounded pass, even when only
        // a subset of the thousands of candidate names fits in a saved record.
        if (internalCount > 1024) limited = true;
        lifted.addAll(pending);
        rows.addAll(lifted.subList(0, Math.min(1024, lifted.size())));
        return "{\"schema\":1,\"omitted\":" + omitted + ",\"limited\":" + limited
            + (discover ? ",\"discovered\":" + internalCount + ",\"attempted\":" + privateAttempts : "") + ",\"data\":" + array(data)
            + ",\"functions\":[" + String.join(",", rows) + "]}";
    }

    @Override
    public void run() throws Exception {
        if (currentProgram == null || !currentProgram.getExecutableFormat().contains("ELF")) {
            throw new IllegalStateException("ELF import required");
        }
        Set<String> exports = new TreeSet<>();
        Set<String> dependencies = new TreeSet<>();
        Map<String, ElfSymbol> candidates = new TreeMap<>();
        Set<String> data = new TreeSet<>();
        String analysis;
        Path result = Path.of(getScriptArgs()[0]);
        // Program entry points include local initialization and teardown routines.
        // Only defined, externally visible dynamic symbols belong in the report.
        try (FileByteProvider input = new FileByteProvider(
                result.resolveSibling("library.so").toFile(), null, AccessMode.READ)) {
            ElfHeader header = new ElfHeader(input, null);
            header.parse();
            ElfSymbolTable table = header.getDynamicSymbolTable();
            if (table == null) throw new IllegalStateException("Dynamic symbols unavailable");
            int omitted = 0;
            Set<String> ambiguous = new TreeSet<>();
            for (ElfSymbol symbol : table.getSymbols()) {
                monitor.checkCancelled();
                if ((!symbol.isGlobal() && !symbol.isWeak()) || symbol.isExternal()) continue;
                if (symbol.getVisibility() != ElfSymbol.STV_DEFAULT &&
                        symbol.getVisibility() != ElfSymbol.STV_PROTECTED) continue;
                String name = symbol.getNameAsString();
                if (name == null || !name.matches("[a-zA-Z_.$][a-zA-Z0-9_.$@]{0,255}")) {
                    omitted++;
                    continue;
                }
                if (exports.contains(name)) ambiguous.add(name);
                if (symbol.getType() == ElfSymbol.STT_FUNC) candidates.put(name, symbol);
                else if (symbol.getType() == ElfSymbol.STT_OBJECT) data.add(name);
                exports.add(name);
                if (exports.size() > 20000) throw new IllegalArgumentException();
            }
            // A name shared by code and data cannot be identified safely.
            candidates.keySet().removeAll(ambiguous);
            data.removeAll(ambiguous);
            boolean discover = getScriptArgs().length == 2 && "discover".equals(getScriptArgs()[1]);
            analysis = functions(candidates, exports, data, header.getImageBase(), omitted, discover);
            for (String name : header.getDynamicLibraryNames()) {
                if (!name.matches("[a-zA-Z0-9_+.-]{1,150}\\.so(?:\\.\\d+)*")) throw new IllegalArgumentException();
                dependencies.add(name);
                if (dependencies.size() > 1024) throw new IllegalArgumentException();
            }
        }
        String report = "{\"exports\":" + array(exports) + ",\"dependencies\":" + array(dependencies) + ",\"analysis\":" + analysis + "}";
        Files.writeString(result, report, StandardOpenOption.CREATE_NEW);
    }
}
