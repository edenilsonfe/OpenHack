// Manual widget check of the Flutter export of the six-screen Kotlin fixture.
// Copy into the generated project's test/ directory, then use flutter test.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recovered_app/main.dart' as app;
import 'package:recovered_app/operation.dart';

void main() {
  test('typed scalar results, invalid input and signed overflow', () {
    expect(compute({'kind': 'absolute'}, '-0'), '0');
    expect(compute({'kind': 'absolute'}, '-37'), '37');
    expect(compute({'kind': 'clamp', 'min': 1, 'max': 2}, '1,2'), '1.2');
    expect(compute({'kind': 'clamp', 'min': 1, 'max': 2}, '4'), '2');
    expect(compute({'kind': 'range', 'min': -1, 'max': 1}, '-1'), 'true');
    expect(compute({'kind': 'range', 'min': -1, 'max': 1}, '-2'), 'false');
    expect(compute({'kind': 'format', 'digits': 2, 'suffix': '%'}, '1.005'), '1.00%');
    final op = {'kind': 'i32', 'tokens': ['p0', 3, 'mul']};
    expect(compute(op, '1000000000'), '-1294967296');
    for (final value in ['1.5', '', 'NaN', 'Infinity', '1000000001']) {
      expect(compute(op, value), 'Invalid input');
    }
  });
  testWidgets('the original button positions run the selected operation', (tester) async {
    await app.main();
    await tester.pumpAndSettle();
    Future<void> follow(String name) async {
      final button = find.widgetWithText(FilledButton, name);
      await tester.ensureVisible(button);
      await tester.tap(button);
      await tester.pumpAndSettle();
      expect(find.descendant(of: find.byType(AppBar), matching: find.text(name)), findsOneWidget);
    }

    for (final name in ['Menu', 'Readings', 'Details']) {
      await follow(name);
    }
    for (final pair in {'20':'68', '0':'32', '100':'212', '-40':'-40', 'bad':'Invalid input'}.entries) {
      await tester.enterText(find.byType(TextFormField), pair.key);
      await tester.tap(find.widgetWithText(FilledButton, 'Convert'));
      await tester.pumpAndSettle();
      expect(find.text(pair.value), findsWidgets);
    }
    for (final name in ['Chart', 'Report', 'Home']) {
      await follow(name);
    }
  });
}
