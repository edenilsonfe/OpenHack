package local.openhack.recovered

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val app = RecoveredApp(this)
        setContent {
            var route by remember { mutableIntStateOf(0) }
            val navigate = remember { RecoveredApp.Navigation { route = it } }
            BackHandler(enabled = route != 0) { app.back(navigate) }
            MaterialTheme(colorScheme = lightColorScheme(primary = Color(0xff07584d))) {
                Column(Modifier.fillMaxSize().safeDrawingPadding()) {
                    Surface(color = Color(0xffe6f4f0)) {
                        Row(Modifier.fillMaxWidth().padding(horizontal = 10.dp), horizontalArrangement = Arrangement.SpaceEvenly) {
                            if (route != 0) TextButton(onClick = { app.back(navigate) }) { Text("Back") }
                            TextButton(onClick = { app.go(RecoveredApp.MENU, navigate) }) { Text("Screens") }
                            if (app.hasRules()) TextButton(onClick = { app.go(RecoveredApp.RULES, navigate) }) { Text("Rules") }
                            if (app.simulation()) TextButton(onClick = { app.go(RecoveredApp.DEMO, navigate) }) { Text("Simulation") }
                        }
                    }
                    Text(app.title(route), style = MaterialTheme.typography.headlineSmall,
                        modifier = Modifier.padding(start = 18.dp, end = 16.dp, top = 16.dp, bottom = 8.dp))
                    key(route) {
                        AndroidView(factory = { app.render(route, navigate) }, modifier = Modifier.fillMaxWidth().weight(1f))
                    }
                }
            }
        }
    }
}
