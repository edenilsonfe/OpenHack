using Microsoft.Maui.Controls;
using Microsoft.Maui.Storage;

namespace Bench;

// Compile to a managed library so the reader can be checked without an
// Android workload or starting any code in this assembly.
public static class Measurements
{
    public static double Fahrenheit(double sample) => sample * 1.8 + 32;
    public static double Bound(double sample) => Math.Clamp(sample, -40.0, 100.0);
    public static double Offset(double sample) => sample - 5.5;
    public static double Unknown(double sample) => Math.Abs(sample) + Math.Cos(sample);
}

public sealed class MagnitudeConverter
{
    public object Convert(object sample) {
        if (sample is int i) return Math.Abs(i);
        if (sample is double d) return Math.Abs(d);
        return sample;
    }
}

public sealed class ConditionalConverter
{
    public object Convert(object sample) {
        if (sample is double d && d < -10) return Math.Abs(d);
        return sample;
    }
}

public class DetailsViewModel
{
    public string Reading { get; set; } = "20";
    public string Result { get; set; } = "";
}

public class HomePage : ContentPage
{
    public HomePage() => InitializeComponent();

    private void InitializeComponent()
    {
        var panel = new VerticalStackLayout();
        panel.Add(new Label { Text = "Simulated measurements" });
        var next = new Button { Text = "Menu" };
        next.Clicked += Next;
        panel.Add(next);
        Content = panel;
    }

    private async void Next(object? sender, EventArgs args) => await Navigation.PushAsync(new MenuPage());
}

public class MenuPage : ContentPage
{
    public MenuPage() => InitializeComponent();

    private void InitializeComponent()
    {
        var panel = new VerticalStackLayout();
        panel.Add(new Label { Text = "Instrument menu" });
        var next = new Button { Text = "Readings" };
        next.Clicked += Next;
        panel.Add(next);
        Content = panel;
    }

    private void Next(object? sender, EventArgs args) => _ = Navigation.PushAsync(new ReadingsPage());
}

public class ReadingsPage : ContentPage
{
    public ReadingsPage() => InitializeComponent();

    private void InitializeComponent()
    {
        var panel = new VerticalStackLayout();
        panel.Add(new Label { Text = "Readings" });
        var search = new SearchBar { Placeholder = "Find a reading" };
        panel.Add(search);
        string[] samples = ["0 °C", "20 °C", "100 °C"];
        var list = new CollectionView { ItemsSource = samples };
        search.TextChanged += (_, e) => list.ItemsSource = samples.Where(x => x.Contains(e.NewTextValue));
        panel.Add(list);
        var next = new Button { Text = "Details" };
        next.Clicked += Next;
        panel.Add(next);
        Content = panel;
    }

    private void Next(object? sender, EventArgs args) => _ = Navigation.PushAsync(new DetailsPage());
}

public class DetailsPage : ContentPage
{
    public DetailsPage() => InitializeComponent();

    private void InitializeComponent()
    {
        var panel = new VerticalStackLayout();
        BindingContext = new DetailsViewModel();
        panel.Add(new Label { Text = "Degrees Celsius" });
        var value = new Entry();
        value.SetBinding(Entry.TextProperty, new Binding("Reading"));
        panel.Add(value);
        var convert = new Button { Text = "Convert" };
        panel.Add(convert);
        var result = new Label();
        panel.Add(result);
        convert.Clicked += (_, _) => {
            if (!double.TryParse(value.Text, out var x) || !(x >= -273.15 && x <= 10000)) {
                result.Text = "Invalid reading";
                return;
            }
            result.Text = Measurements.Fahrenheit(x) + " °F";
            Preferences.Default.Set("last", result.Text);
        };
        var next = new Button { Text = "Chart" };
        next.Clicked += Next;
        panel.Add(next);
        Content = panel;
    }

    private void Next(object? sender, EventArgs args) => _ = Navigation.PushAsync(new ChartPage());
}

public class ChartPage : ContentPage
{
    public ChartPage() => InitializeComponent();

    private void InitializeComponent()
    {
        var panel = new VerticalStackLayout();
        panel.Add(new Label { Text = "Chart" });
        panel.Add(new ProgressBar { Progress = 0.2 });
        var next = new Button { Text = "Report" };
        next.Clicked += Next;
        panel.Add(next);
        Content = panel;
    }

    private void Next(object? sender, EventArgs args) => _ = Navigation.PushAsync(new ReportPage());
}

public class ReportPage : ContentPage
{
    public ReportPage() => InitializeComponent();

    private void InitializeComponent()
    {
        var panel = new VerticalStackLayout();
        panel.Add(new Label { Text = "Report" });
        panel.Add(new Label { Text = Preferences.Default.Get("last", "No saved reading") });
        var next = new Button { Text = "Home" };
        next.Clicked += Next;
        panel.Add(next);
        Content = panel;
    }

    private void Next(object? sender, EventArgs args) => _ = Navigation.PushAsync(new HomePage());
}
