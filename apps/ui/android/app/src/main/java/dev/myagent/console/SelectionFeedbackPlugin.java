package dev.myagent.console;

import android.view.HapticFeedbackConstants;
import android.view.View;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "SelectionFeedback")
public class SelectionFeedbackPlugin extends Plugin {
    @PluginMethod
    public void tick(PluginCall call) {
        View view = getBridge().getWebView();
        view.post(() -> {
            // Honor the user's system setting. Never request vibration permission.
            if (view.isShown() && view.hasWindowFocus()) {
                view.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
            }
        });
        call.resolve();
    }
}
