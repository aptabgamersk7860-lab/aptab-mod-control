package stablefps.stablefpsclient.systems.modules;

import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.Map;

/** Test stand-in; method signatures match the class in the JAR. */
public class Modules {
    private static final Modules INSTANCE = new Modules();
    private final Map<String, Module> modules = new LinkedHashMap<>();

    private Modules() {
        for (String n : new String[]{"auto-totem", "optimizer", "crystal-plus"}) modules.put(n, new Module(n));
    }

    public static Modules get() { return INSTANCE; }
    public Module get(String name) { return modules.get(name); }
    public Collection<Module> getActive() { return modules.values().stream().filter(Module::isActive).toList(); }
}
