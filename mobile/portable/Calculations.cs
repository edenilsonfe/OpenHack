using System.Globalization;
using System.Numerics;
using System.Text.Json;

namespace Recovered;

public static class Calculations
{
    private const string Invalid = "Invalid input";
    private static readonly CultureInfo Locale = CultureInfo.InvariantCulture;

    public static bool TryInput(string raw, out double value) =>
        double.TryParse((raw ?? "").Replace(',', '.'), NumberStyles.Float, Locale, out value)
        && double.IsFinite(value) && Math.Abs(value) <= 1e9;

    private static string Number(double value) =>
        value == 0 ? "0" : value.ToString("R", Locale);

    // Keep the exact binary input until the final half-up rounding step.
    // This also handles decimal values represented just below a halfway point.
    private static string Fixed(double x, int digits)
    {
        if (digits is < 0 or > 6) return Invalid;
        long bits = BitConverter.DoubleToInt64Bits(Math.Abs(x));
        int exponent = (int)(bits >> 52);
        long fraction = bits & ((1L << 52) - 1);
        if (exponent > 0) fraction += 1L << 52;
        int shift = 1075 - Math.Max(1, exponent);
        var numerator = new BigInteger(fraction) * BigInteger.Pow(10, digits);
        var rounded = (numerator + (BigInteger.One << (shift - 1))) >> shift;
        string text = rounded.ToString(Locale).PadLeft(digits + 1, '0');
        return (x < 0 ? "-" : "") + (digits == 0 ? text : text.Insert(text.Length - digits, "."));
    }

    private static string Integer(JsonElement tokens, double x)
    {
        if (x != Math.Truncate(x) || tokens.GetArrayLength() > 31) return Invalid;
        var values = new Stack<int>();
        foreach (var token in tokens.EnumerateArray())
        {
            if (token.ValueKind == JsonValueKind.Number) values.Push(token.GetInt32());
            else if (token.GetString() == "p0") values.Push((int)x);
            else
            {
                if (!values.TryPop(out var b) || !values.TryPop(out var a)) return Invalid;
                switch (token.GetString())
                {
                    case "add": values.Push(unchecked(a + b)); break;
                    case "sub": values.Push(unchecked(a - b)); break;
                    case "mul": values.Push(unchecked(a * b)); break;
                    default: return Invalid;
                }
            }
        }
        return values.Count == 1 ? values.Pop().ToString(Locale) : Invalid;
    }

    public static string Compute(JsonElement operation, string input)
    {
        if (!TryInput(input, out double x)) return Invalid;
        double Get(string name) => operation.GetProperty(name).GetDouble();
        return operation.GetProperty("kind").GetString() switch
        {
            "absolute" => Number(Math.Abs(x)),
            "clamp" => Number(Math.Clamp(x, Get("min"), Get("max"))),
            "range" => x >= Get("min") && x <= Get("max") ? "true" : "false",
            "affine" => Number(x * Get("scale") + Get("offset")),
            "format" => Fixed(x, operation.GetProperty("digits").GetInt32()) + operation.GetProperty("suffix").GetString(),
            "i32" => Integer(operation.GetProperty("tokens"), x),
            _ => Invalid
        };
    }

    public static string Simulation(string input) =>
        TryInput(input, out double value) && value is >= -273.15 and <= 10000
            ? Fixed(value * 1.8 + 32, 1) + " °F" : "Invalid temperature";
}
