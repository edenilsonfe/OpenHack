// Only the bounded operations in the OpenHack application model are supported.
typedef RecordData = Map<String, dynamic>;

const invalid = 'Invalid input';

String number(num value) {
  if (value == 0) return '0';
  final text = value.toString();
  return text.endsWith('.0') ? text.substring(0, text.length - 2) : text;
}

double? decimalInput(String input) {
  final value = double.tryParse(input.trim().replaceAll(',', '.'));
  return value == null || !value.isFinite || value.abs() > 1e9 ? null : value;
}

String compute(RecordData op, String input) {
  final x = decimalInput(input);
  if (x == null) return invalid;
  switch (op['kind']) {
    case 'absolute':
      return number(x.abs());
    case 'clamp':
      return number(x.clamp(op['min'], op['max']));
    case 'affine':
      return number(x * op['scale'] + op['offset']);
    case 'range':
      return (x >= op['min'] && x <= op['max']).toString();
    case 'format':
      return (x == 0 ? 0 : x).toStringAsFixed(op['digits']) + op['suffix'];
    case 'i32':
      if (x != x.truncate() || op['tokens'].length > 31) return invalid;
      final stack = <int>[];
      for (final token in op['tokens']) {
        if (token is int || token == 'p0') {
          stack.add(token is int ? token : x.toInt());
          continue;
        }
        if (stack.length < 2) return invalid;
        final b = stack.removeLast(), a = stack.removeLast();
        final int? result = switch (token) {
          'add' => a + b,
          'sub' => a - b,
          'mul' => a * b,
          _ => null,
        };
        if (result == null) return invalid;
        stack.add(result.toSigned(32));
      }
      return stack.length == 1 ? stack.single.toString() : invalid;
    default:
      return invalid;
  }
}
