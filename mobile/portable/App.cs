using System.Text.Json;
using Microsoft.Maui;
using Microsoft.Maui.Controls;
using Microsoft.Maui.Graphics;

namespace Recovered;

public class App : Application
{
    private static string Read(JsonElement row, string key) =>
        row.TryGetProperty(key, out var p) ? p.GetString() ?? "" : "";

    private static void AddInput(VerticalStackLayout body, string label, Func<string, string> run)
    {
        var value = new Entry { Placeholder = label };
        var result = new Label();
        value.TextChanged += (_, e) => result.Text = run(e.NewTextValue);
        body.Add(value);
        body.Add(result);
    }

    protected override Window CreateWindow(IActivationState activationState)
    {
        using var stream = typeof(App).Assembly.GetManifestResourceStream("application.json")!;
        var data = JsonSerializer.Deserialize<JsonElement>(stream);
        var screens = data.GetProperty("screens").EnumerateArray().ToArray();
        var rules = data.GetProperty("rules").EnumerateArray().ToDictionary(r => Read(r, "id"));
        var images = data.GetProperty("images");
        var scroll = new ScrollView();
        var history = new List<JsonElement>();

        void Show(JsonElement screen)
        {
            var body = new VerticalStackLayout { Padding = 20, Spacing = 10 };
            if (history.Count > 0)
            {
                var back = new Button { Text = "Back" };
                back.Clicked += (_, _) => {
                    var prior = history[^1];
                    history.RemoveAt(history.Count - 1);
                    Show(prior);
                };
                body.Add(back);
            }
            void Open(string id)
            {
                if (id == Read(screen, "id")) return;
                if (history.Count == 100) history.RemoveAt(0);
                history.Add(screen);
                Show(screens.First(item => Read(item, "id") == id));
            }
            void Link(string title, string id)
            {
                var button = new Button { Text = title };
                button.Clicked += (_, _) => Open(id);
                body.Add(button);
            }

            body.Add(new Label { Text = Read(screen, "title"), FontSize = 26 });
            body.Add(new Label { Text = "Independent preview · unresolved actions disabled" });
            var inputs = new Dictionary<int, Entry>();
            var outputs = new Dictionary<int, Label>();
            var controls = screen.GetProperty("controls").EnumerateArray().ToArray();
            var actions = screen.TryGetProperty("actions", out var array)
                ? array.EnumerateArray().ToDictionary(row => row.GetProperty("button").GetInt32())
                : new Dictionary<int, JsonElement>();
            for (int i = 0; i < controls.Length; ++i)
            {
                var w = controls[i];
                if (w.TryGetProperty("folded", out _) || Read(w, "type") == "container") continue;
                string title = Read(w, "display");
                if (title.Length == 0) title = Read(w, "text");
                if (title.Length == 0) title = Read(w, "name");
                ImageSource picture = null;
                if (images.TryGetProperty(Read(w, "image"), out var png))
                {
                    var bytes = png.GetBytesFromBase64();
                    picture = ImageSource.FromStream(() => new MemoryStream(bytes, false));
                }
                View control;
                Label extra = null;
                switch (Read(w, "type"))
                {
                    case "button":
                        var button = new Button { Text = title, ImageSource = picture };
                        string next = Read(w, "navigate");
                        if (next.Length > 0) button.Clicked += (_, _) => Open(next);
                        else if (actions.TryGetValue(i, out var action))
                        {
                            int input = action.GetProperty("input").GetInt32();
                            int output = action.TryGetProperty("output", out var dest) ? dest.GetInt32() : i;
                            if (output == i) outputs[i] = extra = new Label();
                            var rule = rules[Read(action, "operation")].GetProperty("operation");
                            button.Clicked += (_, _) => outputs[output].Text = Calculations.Compute(rule, inputs[input].Text);
                        }
                        else button.IsEnabled = false;
                        control = button;
                        break;
                    case "input": control = inputs[i] = new Entry { Placeholder = title }; break;
                    case "toggle": control = new CheckBox(); break;
                    case "image" when picture != null:
                        control = new Image { Source = picture, HeightRequest = 64 };
                        break;
                    default:
                        if (w.TryGetProperty("sample", out var sample) && rules.TryGetValue(Read(w, "rule"), out var op))
                            title = Calculations.Compute(op.GetProperty("operation"), sample.GetRawText());
                        var label = outputs[i] = new Label { Text = title };
                        if (w.TryGetProperty("color", out var color)) label.TextColor = Color.FromArgb(color.GetString());
                        if (w.TryGetProperty("size", out var size)) label.FontSize = size.GetDouble();
                        control = label;
                        break;
                }
                control.Margin = new Thickness(w.GetProperty("depth").GetInt32() * 8, 0, 0, 0);
                body.Add(control);
                if (extra != null) body.Add(extra);
            }
            foreach (var route in screen.GetProperty("routes").EnumerateArray())
            {
                string id = Read(route, "to"), label = Read(route, "label");
                if (!controls.Any(w => Read(w, "navigate") == id && Read(w, "display") == label))
                    Link(label, id);
            }
            foreach (var rule in rules.Values)
                AddInput(body, Read(rule, "title"), x => Calculations.Compute(rule.GetProperty("operation"), x));
            if (data.GetProperty("simulation").GetBoolean())
                AddInput(body, "Simulation · °C", Calculations.Simulation);
            body.Add(new Label { Text = "Screens" });
            foreach (var item in screens) Link(Read(item, "title"), Read(item, "id"));
            scroll.Content = body;
            _ = scroll.ScrollToAsync(0, 0, false);
        }

        Show(screens[0]);
        return new Window(new ContentPage { Content = scroll });
    }
}
