import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'operation.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final model = jsonDecode(await rootBundle.loadString('assets/application.json'));
  runApp(MaterialApp(home: RecoveredApp(model: model)));
}

class RecoveredApp extends StatefulWidget {
  final RecordData model;
  const RecoveredApp({super.key, required this.model});

  @override
  State<RecoveredApp> createState() => _Preview();
}

class _Preview extends State<RecoveredApp> {
  int index = 0;
  final values = <int, String>{};
  final results = <int, String>{};
  final switches = <int, bool>{};
  final history = <int>[];

  List get screens => widget.model['screens'];
  RecordData get screen => screens[index];
  List get controls => screen['controls'];
  List get rules => widget.model['rules'];
  RecordData rule(String id) => rules.firstWhere((r) => r['id'] == id)['operation'];

  void select(int target, {bool remember = true}) {
    if (target < 0 || target == index) return;
    setState(() {
      if (remember) {
        if (history.length >= 100) history.removeAt(0);
        history.add(index);
      }
      index = target;
      values.clear();
      results.clear();
      switches.clear();
    });
  }

  void open(String id) => select(screens.indexWhere((s) => s['id'] == id));

  Widget control(int i) {
    final w = controls[i];
    final title = w['display'] ?? w['text'] ?? w['name'];
    final image = widget.model['images'][w['image']];
    final action = (screen['actions'] ?? const []).firstWhere(
      (a) => a['button'] == i, orElse: () => null,
    );
    if (w['folded'] == true || w['type'] == 'container') {
      return const SizedBox.shrink();
    }
    Widget? picture;
    if (image != null) picture = Image.memory(base64Decode(image), height: 60);
    switch (w['type']) {
      case 'input':
        return TextFormField(
          initialValue: values[i],
          decoration: InputDecoration(labelText: title),
          onChanged: (v) => values[i] = v,
        );
      case 'toggle':
        return SwitchListTile(
          value: switches[i] ?? false,
          title: Text(title),
          onChanged: (v) => setState(() => switches[i] = v),
        );
      case 'button':
        VoidCallback? press;
        if (w['navigate'] != null) {
          press = () => open(w['navigate']);
        } else if (action != null) {
          press = () => setState(() {
            results[action['output'] ?? i] = compute(
              rule(action['operation']), values[action['input']] ?? '',
            );
          });
        }
        return Column(children: [
          FilledButton(
            onPressed: press,
            child: Column(mainAxisSize: MainAxisSize.min, children: [
              if (picture != null) picture,
              Text(title),
            ]),
          ),
          if (results.containsKey(i)) Text(results[i]!),
        ]);
      default:
        if (picture != null && w['type'] == 'image') return picture;
        final sample = w['rule'] != null && w['sample'] != null
            ? compute(rule(w['rule']), w['sample'].toString())
            : title;
        return Text(results[i] ?? sample, style: TextStyle(
          fontSize: (w['size'] as num?)?.toDouble(),
          color: w['color'] == null ? null : Color(
            0xff000000 | int.parse(w['color'].substring(1), radix: 16),
          ),
        ));
    }
  }

  bool separate(dynamic route) => !controls.any(
    (w) => w['navigate'] == route['to'] && w['display'] == route['label'],
  );

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: Text(screen['title']),
        leading: history.isEmpty ? null : BackButton(
          onPressed: () => select(history.removeLast(), remember: false),
        ),
      ),
      body: ListView(key: ValueKey(index), padding: const EdgeInsets.all(18), children: [
        DropdownButton<int>(
          value: index, isExpanded: true,
          items: [
            for (int i = 0; i < screens.length; i++)
              DropdownMenuItem(value: i, child: Text(screens[i]['title'])),
          ],
          onChanged: (v) { if (v != null) select(v); },
        ),
        const Text('Approximate layout · unresolved actions disabled'),
        for (int i = 0; i < controls.length; i++)
          Padding(
            padding: EdgeInsets.only(left: 8.0 * controls[i]['depth'], top: 6),
            child: control(i),
          ),
        for (final link in screen['routes'])
          if (separate(link))
            FilledButton(onPressed: () => open(link['to']), child: Text(link['label'])),
        for (final r in rules)
          Calculation(title: r['title'], run: (v) => compute(r['operation'], v)),
        if (widget.model['simulation'])
          Calculation(title: 'Simulation · °C', run: (v) {
            final x = decimalInput(v);
            if (x == null || x < -273.15 || x > 10000) return 'Invalid temperature';
            return (x * 1.8 + 32).toStringAsFixed(1) + ' °F';
          }),
      ]),
    );
  }
}

class Calculation extends StatefulWidget {
  final String title;
  final String Function(String) run;
  const Calculation({super.key, required this.title, required this.run});

  @override
  State<Calculation> createState() => _CalculationState();
}

class _CalculationState extends State<Calculation> {
  String result = '';
  @override
  Widget build(BuildContext context) => Column(children: [
    TextField(
      decoration: InputDecoration(labelText: widget.title),
      onChanged: (v) => setState(() => result = widget.run(v)),
    ),
    Text(result),
  ]);
}
