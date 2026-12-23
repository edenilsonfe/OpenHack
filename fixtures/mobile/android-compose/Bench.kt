package local.openhack.bench

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.material3.*
import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.*

fun fahrenheit(sample: Double) = sample * 1.8 + 32.0

class Home : ComponentActivity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        setContent { HomeScreen() }
    }

    @Composable fun HomeScreen() {
        Column {
            Text("Simulated measurements")
            Button(onClick = { startActivity(Intent(this@Home, Menu::class.java)) }) {
                Text("Menu")
            }
        }
    }
}

class Menu : ComponentActivity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        setContent { MenuScreen() }
    }

    @Composable fun MenuScreen() {
        Column {
            Text("Instrument menu")
            Button(onClick = { startActivity(Intent(this@Menu, Readings::class.java)) }) {
                Text("Readings")
            }
        }
    }
}

class Readings : ComponentActivity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        setContent { ReadingsScreen() }
    }

    @Composable fun ReadingsScreen() {
        Column {
            Text("Readings")
            var query by remember { mutableStateOf("") }
            TextField(query, { query = it }, label = { Text("Find a reading") })
            for (s in listOf("0 °C", "20 °C", "100 °C")) {
                if (s.contains(query)) Text(s)
            }
            Button(onClick = { startActivity(Intent(this@Readings, Details::class.java)) }) {
                Text("Details")
            }
        }
    }
}

class Details : ComponentActivity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        setContent { DetailsScreen() }
    }

    @Composable fun DetailsScreen() {
        Column {
            Text("Degrees Celsius")
            var sample by remember { mutableStateOf("20") }
            var output by remember { mutableStateOf("") }
            TextField(sample, { sample = it })
            Button(onClick = {
                val value = sample.toDoubleOrNull()
                if (value != null && value in -273.15..10000.0) {
                    output = fahrenheit(value).toString() + " °F"
                    getSharedPreferences("history", 0).edit().putString("last", output).apply()
                } else output = "Invalid reading"
            }) { Text("Convert") }
            Text(output)
            Button(onClick = { startActivity(Intent(this@Details, Chart::class.java)) }) {
                Text("Chart")
            }
        }
    }
}

class Chart : ComponentActivity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        setContent { ChartScreen() }
    }

    @Composable fun ChartScreen() {
        Column {
            Text("Chart")
            LinearProgressIndicator(progress = { 0.2f })
            Button(onClick = { startActivity(Intent(this@Chart, Report::class.java)) }) {
                Text("Report")
            }
        }
    }
}

class Report : ComponentActivity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        setContent { ReportScreen() }
    }

    @Composable fun ReportScreen() {
        Column {
            Text("Report")
            Text(getSharedPreferences("history", 0).getString("last", "No saved reading").orEmpty())
            Button(onClick = { startActivity(Intent(this@Report, Home::class.java)) }) {
                Text("Home")
            }
        }
    }
}
