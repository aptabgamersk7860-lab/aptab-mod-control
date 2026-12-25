package stablefps.stablefpsclient.systems.modules;

/** Test stand-in; method signatures match the class in the JAR. */
public class Module {
    public final String name;
    private boolean active;

    public Module(String name) { this.name = name; }
    public void toggle() { active = !active; }
    public void enable() { if (!active) toggle(); }
    public void disable() { if (active) toggle(); }
    public boolean isActive() { return active; }
}
