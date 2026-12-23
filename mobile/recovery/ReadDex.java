import com.google.gson.Gson;
import jadx.api.*;
import jadx.core.dex.nodes.MethodNode;
import jadx.api.plugins.input.insns.InsnData;
import java.io.*;
import java.util.*;

public final class ReadDex {
    static final Gson JSON = new Gson();
    static int remaining = 12000000;
    static String clip(Object s, int max) {
        String text = String.valueOf(s);
        return text.substring(0, Math.min(text.length(), max));
    }
    static String base(JavaClass c) {
        var parent = c.getClassNode().getSuperClass();
        return parent == null ? "" : parent.toString();
    }
    static int rank(JavaClass c) {
        String name = c.getRawName();
        if (name.matches("^(kotlinx?|androidx?|java|org\\.jetbrains|com\\.google|io\\.flutter|mono|microsoft\\.(maui|android)|com\\.facebook\\.react)\\..*")) return 5;
        if (base(c).matches(".*(Activity|Fragment|View|Layout|ProgressBar|Widget)$")) return 0;
        if (name.endsWith("Kt") || name.endsWith("ViewModel")) return 1;
        return 2;
    }
    // If JADX lost a composable body, keep only a verifiable straight-line
    // connection from a compiler singleton's returned value to a Material
    // button's content argument. No text constants or arbitrary instructions
    // from the DEX are returned by this fallback.
    private static final class ButtonContent {
        private static final String CONTENT = "Lkotlin/jvm/functions/Function3;";
        private static final String COMPOSER = "Landroidx/compose/runtime/Composer;";
        private final String method;
        private final List<Object> calls;
        private String owner, getter;
        private int register = -1, at;

        ButtonContent(String method, List<Object> calls) {
            this.method = method;
            this.calls = calls;
        }
        void read(InsnData instruction) {
            if (calls.size() >= 128) return;
            int pc = instruction.getOffset();
            String opcode = instruction.getOpcode().name();
            if (opcode.startsWith("INVOKE_VIRTUAL")) {
                owner = null;
                instruction.decode();
                var ref = instruction.getIndexAsMethod();
                if (ref == null) return;
                ref.load();
                String type = ref.getParentClassType();
                if (type.length() <= 410 && type.contains("ComposableSingletons$") &&
                        ref.getName().startsWith("getLambda$") && ref.getArgTypes().isEmpty() &&
                        CONTENT.equals(ref.getReturnType())) {
                    owner = type;
                    getter = clip(ref.getName(), 150);
                    register = -1;
                    at = pc;
                }
                return;
            }
            if (owner == null || pc - at > 64) { owner = null; return; }
            instruction.decode();
            if (register == -1) {
                if (opcode.equals("MOVE_RESULT") && instruction.getRegsCount() == 1)
                    register = instruction.getReg(0);
                else owner = null;
                return;
            }
            if (opcode.equals("CONST") || opcode.equals("MOVE_OBJECT") || opcode.equals("MOVE")) {
                if (instruction.getReg(0) == register) owner = null;
                return;
            }
            String singleton = owner;
            owner = null;
            if (!opcode.startsWith("INVOKE_STATIC")) return;
            var target = instruction.getIndexAsMethod();
            if (target == null) return;
            target.load();
            if (!Set.of("Landroidx/compose/material/ButtonKt;", "Landroidx/compose/material3/ButtonKt;")
                    .contains(target.getParentClassType()) ||
                !Set.of("Button", "OutlinedButton", "FilledTonalButton", "TextButton").contains(target.getName()))
                return;
            var args = target.getArgTypes();
            int pos = args.indexOf(COMPOSER) - 1;
            if (pos < 1 || !CONTENT.equals(args.get(pos)) ||
                    !"Lkotlin/jvm/functions/Function0;".equals(args.get(0))) return;
            int slot = 0;
            for (int i=0; i<pos; ++i) slot += Set.of("D","J").contains(args.get(i)) ? 2 : 1;
            if (slot < instruction.getRegsCount() && instruction.getReg(slot) == register) {
                calls.add(Map.of("holder", singleton, "getter", getter, "type", target.getName(),
                        "method", method, "pc", pc));
            }
        }
    }
    public static void main(String[] args) throws Exception {
        JadxArgs options = new JadxArgs();
        options.setThreadsCount(2);
        options.setInputFile(new File(args[0]));
        options.setSkipResources(true);
        options.setSkipFilesSave(true);
        options.setDeobfuscationOn(false);
        options.setInlineMethods(false);
        options.setInlineAnonymousClasses(false);
        options.setShowInconsistentCode(false);
        options.setCommentsLevel(CommentsLevel.NONE);
        try (var reader = new JadxDecompiler(options);
             var writer = new BufferedWriter(new OutputStreamWriter(new FileOutputStream(args[1]), "UTF-8"))) {
            reader.load();
            List<JavaClass> list = new ArrayList<>(reader.getClassesWithInners());
            list.sort(Comparator.comparingInt(ReadDex::rank));
            int seen = 0, methods = 0, bytes = 0, sources = 0;
            for (JavaClass cls : list) {
                if (++seen > 5000 || methods > 19000 || bytes > 28*1024*1024) {
                    writer.write("{\"limited\":true}\n");
                    break;
                }
                Map<String,Object> row = new LinkedHashMap<>();
                row.put("name", clip(cls.getRawName(),410));
                if (rank(cls)==5) {
                    row.put("dependency",true);
                    writer.write(JSON.toJson(row));
                    writer.newLine();
                    continue;
                }
                row.put("parent", clip(base(cls),410));
                row.put("interface", cls.getAccessInfo().isInterface());
                row.put("interfaces", cls.getClassNode().getInterfaces().stream().limit(32).map(x->clip(x,350)).toList());
                if (rank(cls)<5 && sources < 360 && remaining>0 && !cls.isNoCode()) {
                    try {
                        String code = cls.getCode();
                        row.put("source", clip(code, Math.min(80000,remaining)));
                        row.put("partial", code.length() > Math.min(80000, remaining) || code.contains("Method not decompiled"));
                        remaining -= Math.min(80000,code.length());
                        sources++;
                    } catch (RuntimeException e) {
                        row.put("partial",true);
                    }
                }
                List<Object> routines = new ArrayList<>();
                List<Object> content = new ArrayList<>();
                boolean incompleteUi = Boolean.TRUE.equals(row.get("partial")) &&
                    String.valueOf(row.get("source")).contains("Composer");
                for (JavaMethod jm: cls.getMethods()) {
                    if (++methods > 19000) break;
                    MethodNode m = jm.getMethodNode();
                    if (incompleteUi && content.size() < 128 && m.getCodeReader() != null) {
                        try {
                            var body = m.getCodeReader();
                            if (body.getUnitsCount() <= 32768)
                                body.visitInstructions(new ButtonContent(clip(jm.getName(), 90), content)::read);
                        } catch (RuntimeException ignored) {
                            // An unreadable method stays partial.
                        }
                    }
                    Map<String,Object> fn = new LinkedHashMap<>();
                    fn.put("id",clip(m.getMethodInfo().getRawFullId(),600));
                    fn.put("signature",clip(m.getMethodInfo().getShortId(),450));
                    fn.put("name",clip(jm.getName(),150));
                    fn.put("body", !m.isNoCode());
                    fn.put("offset",m.getMethodCodeOffset());
                    fn.put("usedBy",m.getUseIn().stream().limit(20).map(n->clip(n.getMethodInfo().getRawFullId(),600)).toList());
                    routines.add(fn);
                }
                row.put("methods",routines);
                if (!content.isEmpty()) row.put("buttonContent", content);
                row.put("fields",cls.getFields().stream().limit(70).map(f->clip(f.getRawName(),200)).toList());
                String output=JSON.toJson(row);
                writer.write(output);
                writer.newLine();
                bytes += output.length();
            }
        }
    }
}
