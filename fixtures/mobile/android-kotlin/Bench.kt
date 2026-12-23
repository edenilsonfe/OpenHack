package local.openhack.bench

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.widget.*

fun fahrenheit(sample: Double) = sample * 1.8 + 32.0

class Home : Activity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val layout = LinearLayout(this)
        layout.orientation = LinearLayout.VERTICAL
        val title = TextView(this)
        layout.addView(title)
        title.text = "Simulated measurements"
        val go = Button(this)
        go.text = "Menu"
        go.setOnClickListener { startActivity(Intent(this, Menu::class.java)) }
        layout.addView(go)
        setContentView(layout)
    }
}

class Menu : Activity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val layout = LinearLayout(this)
        layout.orientation = LinearLayout.VERTICAL
        val title = TextView(this)
        layout.addView(title)
        title.text = "Instrument menu"
        val go = Button(this)
        go.text = "Readings"
        go.setOnClickListener { startActivity(Intent(this, Readings::class.java)) }
        layout.addView(go)
        setContentView(layout)
    }
}

class Readings : Activity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val layout = LinearLayout(this)
        layout.orientation = LinearLayout.VERTICAL
        val title = TextView(this)
        layout.addView(title)
        title.text = "Readings"
        val search = SearchView(this)
        search.queryHint = "Find a reading"
        layout.addView(search)
        val rows = ListView(this)
        val data = ArrayAdapter(this, android.R.layout.simple_list_item_1, arrayOf("0 °C", "20 °C", "100 °C"))
        rows.adapter = data
        layout.addView(rows, LinearLayout.LayoutParams(-1, 420))
        search.setOnQueryTextListener(object : SearchView.OnQueryTextListener {
            override fun onQueryTextSubmit(query: String) = false
            override fun onQueryTextChange(value: String): Boolean {
                data.filter.filter(value)
                return true
            }
        })
        val go = Button(this)
        go.text = "Details"
        go.setOnClickListener { startActivity(Intent(this, Details::class.java)) }
        layout.addView(go)
        setContentView(layout)
    }
}

class Details : Activity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val layout = LinearLayout(this)
        layout.orientation = LinearLayout.VERTICAL
        val title = TextView(this)
        layout.addView(title)
        title.text = "Degrees Celsius"
        val input = EditText(this)
        input.setText("20")
        layout.addView(input)
        val convert = Button(this)
        convert.text = "Convert"
        layout.addView(convert)
        val output = TextView(this)
        layout.addView(output)
        convert.setOnClickListener {
            val x = input.text.toString().toDoubleOrNull()
            if (x != null && x in -273.15..10000.0) {
                val result = fahrenheit(x).toString() + " °F"
                output.text = result
                getSharedPreferences("history", 0).edit().putString("last", result).apply()
            } else output.text = "Invalid reading"
        }
        val go = Button(this)
        go.text = "Chart"
        go.setOnClickListener { startActivity(Intent(this, Chart::class.java)) }
        layout.addView(go)
        setContentView(layout)
    }
}

class Chart : Activity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val layout = LinearLayout(this)
        layout.orientation = LinearLayout.VERTICAL
        val title = TextView(this)
        layout.addView(title)
        title.text = "Chart"
        val gauge = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal)
        gauge.progress = 20
        layout.addView(gauge)
        val go = Button(this)
        go.text = "Report"
        go.setOnClickListener { startActivity(Intent(this, Report::class.java)) }
        layout.addView(go)
        setContentView(layout)
    }
}

class Report : Activity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val layout = LinearLayout(this)
        layout.orientation = LinearLayout.VERTICAL
        val title = TextView(this)
        layout.addView(title)
        title.text = "Report"
        val history = TextView(this)
        history.text = getSharedPreferences("history", 0).getString("last", "No saved reading")
        layout.addView(history)
        val go = Button(this)
        go.text = "Home"
        go.setOnClickListener { startActivity(Intent(this, Home::class.java)) }
        layout.addView(go)
        setContentView(layout)
    }
}
