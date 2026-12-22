// Read the ELF dynamic export table and declared dependencies of the fixed input.
//@category OpenHack
import ghidra.app.script.GhidraScript;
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

public class MobileInventory extends GhidraScript {
    private static String array(Set<String> names) {
        // Only identifiers validated below enter the output.
        return names.stream().map(name -> "\"" + name + "\"").collect(Collectors.joining(",", "[", "]"));
    }

    @Override
    public void run() throws Exception {
        if (currentProgram == null || !currentProgram.getExecutableFormat().contains("ELF")) {
            throw new IllegalStateException("ELF import required");
        }
        Set<String> exports = new TreeSet<>();
        Set<String> dependencies = new TreeSet<>();
        Path result = Path.of(getScriptArgs()[0]);
        // Program entry points include local initialization and teardown routines.
        // Only defined, externally visible dynamic symbols belong in the report.
        try (FileByteProvider input = new FileByteProvider(
                result.resolveSibling("library.so").toFile(), null, AccessMode.READ)) {
            ElfHeader header = new ElfHeader(input, null);
            header.parse();
            ElfSymbolTable table = header.getDynamicSymbolTable();
            if (table == null) throw new IllegalStateException("Dynamic symbols unavailable");
            for (ElfSymbol symbol : table.getSymbols()) {
                monitor.checkCancelled();
                if ((!symbol.isGlobal() && !symbol.isWeak()) || symbol.isExternal()) continue;
                if (symbol.getVisibility() != ElfSymbol.STV_DEFAULT &&
                        symbol.getVisibility() != ElfSymbol.STV_PROTECTED) continue;
                String name = symbol.getNameAsString();
                if (name == null || !name.matches("[a-zA-Z_.$][a-zA-Z0-9_.$@]{0,255}")) throw new IllegalArgumentException();
                exports.add(name);
                if (exports.size() > 20000) throw new IllegalArgumentException();
            }
            for (String name : header.getDynamicLibraryNames()) {
                if (!name.matches("[a-zA-Z0-9_+.-]{1,150}\\.so(?:\\.\\d+)*")) throw new IllegalArgumentException();
                dependencies.add(name);
                if (dependencies.size() > 1024) throw new IllegalArgumentException();
            }
        }
        String report = "{\"exports\":" + array(exports) + ",\"dependencies\":" + array(dependencies) + "}";
        Files.writeString(result, report, StandardOpenOption.CREATE_NEW);
    }
}
