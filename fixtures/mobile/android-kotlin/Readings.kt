package local.openhack.reference

import android.app.Activity
import android.content.Context
import android.os.Bundle
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView

// Fixture local. Cada valor já chega convertido. Sem comunicação externa.
class ReadingsActivity : Activity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val panel = ReadingPanel(this)
        panel.display(42)
        setContentView(panel)
    }
}

class ReadingPanel(context: Context) : LinearLayout(context) {
    private val label = TextView(context)
    private val graph = ReadingGraph(context)
    init {
        orientation = VERTICAL
        addView(label)
        addView(graph)
    }
    fun display(sample: Int?) {
        label.text = if (sample == null) "Sem leitura" else "$sample %"
        graph.progress = sample ?: 0
    }
}

class ReadingGraph(context: Context) :
    ProgressBar(context, null, android.R.attr.progressBarStyleHorizontal)
