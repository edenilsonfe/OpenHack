import 'dart:io';
import 'package:flutter/material.dart';

// This fixture uses only its local cache and a deterministic list of samples.
void main() => runApp(const MaterialApp(home: HomeScreen()));
double fahrenheit(double value) => value * 1.8 + 32;
final history = File('${Directory.systemTemp.path}/instrument-bench.txt');

class HomeScreen extends StatelessWidget {
  const HomeScreen({super.key});

  @override
  Widget build(BuildContext context) => Scaffold(
    body: SafeArea(child: Column(
      children: [
        const Text('Simulated measurements'),
        ElevatedButton(
          onPressed: () => Navigator.push(context, MaterialPageRoute(
            builder: (context) => const MenuScreen())),
          child: const Text('Menu'),
        ),
      ],
    )),
  );
}

class MenuScreen extends StatelessWidget {
  const MenuScreen({super.key});

  @override
  Widget build(BuildContext context) => Scaffold(
    body: SafeArea(child: Column(
      children: [
        const Text('Instrument menu'),
        ElevatedButton(
          onPressed: () => Navigator.push(context, MaterialPageRoute(
            builder: (context) => const ReadingsScreen())),
          child: const Text('Readings'),
        ),
      ],
    )),
  );
}

class ReadingsScreen extends StatefulWidget {
  const ReadingsScreen({super.key});
  @override
  State<ReadingsScreen> createState() => _ReadingsState();
}

class _ReadingsState extends State<ReadingsScreen> {
  String query = '';
  @override
  Widget build(BuildContext context) => Scaffold(
    body: SafeArea(child: Column(
      children: [
        TextField(decoration: const InputDecoration(labelText: 'Find a reading'),
          onChanged: (text) => setState(() => query = text)),
        Expanded(child: ListView(children: [
          for (final sample in ['0 °C', '20 °C', '100 °C'])
            if (sample.contains(query)) ListTile(title: Text(sample)),
        ])),
        ElevatedButton(
          onPressed: () => Navigator.push(context, MaterialPageRoute(
            builder: (context) => const DetailsScreen())),
          child: const Text('Details'),
        ),
      ],
    )),
  );
}

class DetailsScreen extends StatefulWidget {
  const DetailsScreen({super.key});
  @override
  State<DetailsScreen> createState() => _DetailsState();
}

class _DetailsState extends State<DetailsScreen> {
  String sample = '';
  String result = '';

  void convert() {
    final x = double.tryParse(sample);
    if (x == null || !x.isFinite || x < -273.15 || x > 10000) {
      setState(() => result = 'Invalid reading');
      return;
    }
    setState(() => result = '${fahrenheit(x)} °F');
    history.writeAsStringSync(result);
  }
  @override
  Widget build(BuildContext context) => Scaffold(
    body: SafeArea(child: Column(
      children: [
        TextField(decoration: const InputDecoration(labelText: 'Degrees Celsius'),
          onChanged: (value) => sample = value),
        FilledButton(onPressed: convert, child: const Text('Convert')),
        Text(result),
        ElevatedButton(
          onPressed: () => Navigator.push(context, MaterialPageRoute(
            builder: (context) => const ChartScreen())),
          child: const Text('Chart'),
        ),
      ],
    )),
  );
}

class ChartScreen extends StatelessWidget {
  const ChartScreen({super.key});

  @override
  Widget build(BuildContext context) => Scaffold(
    body: SafeArea(child: Column(
      children: [
        const Text('Chart'),
        const LinearProgressIndicator(value: 0.2),
        ElevatedButton(
          onPressed: () => Navigator.push(context, MaterialPageRoute(
            builder: (context) => const ReportScreen())),
          child: const Text('Report'),
        ),
      ],
    )),
  );
}

class ReportScreen extends StatelessWidget {
  const ReportScreen({super.key});

  @override
  Widget build(BuildContext context) => Scaffold(
    body: SafeArea(child: Column(
      children: [
        const Text('Report'),
        FutureBuilder<String>(
          future: history.readAsString(),
          builder: (context, snapshot) => Text(snapshot.data ?? 'No saved reading'),
        ),
        ElevatedButton(
          onPressed: () => Navigator.push(context, MaterialPageRoute(
            builder: (context) => const HomeScreen())),
          child: const Text('Home'),
        ),
      ],
    )),
  );
}
