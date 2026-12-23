package local.openhack.recovered;

import java.util.Locale;

/** Local example only. This interface has no transport or hardware commands. */
public interface MeasurementSource {
    double sample(double input);
    boolean isConnected();
    void setConnected(boolean connected);

    final class Simulation implements MeasurementSource {
        private boolean connected=true;
        @Override public boolean isConnected(){return connected;}
        @Override public void setConnected(boolean connected){this.connected=connected;}
        @Override public double sample(double input){
            if(!connected)throw new IllegalStateException("Disconnected");
            if(!Double.isFinite(input)||input< -273.15 || input>10000)throw new IllegalArgumentException();
            return input;
        }
    }

    static String describe(double c){
        return String.format(Locale.ROOT,"%.1f °C  •  %.1f °F",c,c*1.8+32);
    }
}
