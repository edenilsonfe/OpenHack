// Limit optional discovery to code boundaries and references in this offline project.
//@category OpenHack
import ghidra.app.script.GhidraScript;
import java.util.Map;
import java.util.Set;

public class MobileFunctionScope extends GhidraScript {
    @Override public void run() throws Exception {
        Set<String> analyzers = Set.of("Disassemble Entry Points", "Create Function", "Reference",
            "Function Start Search", "Function Start Search After Data", "Function Start Search After Code");
        for (Map.Entry<String, String> option : getCurrentAnalysisOptionsAndValues(currentProgram).entrySet()) {
            String name = option.getKey();
            if (!name.contains(".") && "true".equals(option.getValue()) && !analyzers.contains(name)) {
                setAnalysisOption(currentProgram, name, "false");
            }
        }
    }
}
