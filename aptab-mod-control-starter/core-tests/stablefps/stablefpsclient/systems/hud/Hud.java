package stablefps.stablefpsclient.systems.hud;

/** Test stand-in; the members match the class in the JAR. */
public class Hud {
    private static final Hud INSTANCE = new Hud();
    public boolean active;

    public static Hud get() { return INSTANCE; }
}
