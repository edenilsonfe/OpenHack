import 'package:flutter/material.dart';

// Fixture local de apresentação. O valor já chega convertido.
void main() => runApp(const MaterialApp(home: ReadingsScreen()));

class ReadingsScreen extends StatelessWidget {
  const ReadingsScreen({super.key});

  @override
  Widget build(BuildContext context) =>
      const Scaffold(body: Center(child: ReadingPanel(sample: 42)));
}

class ReadingPanel extends StatelessWidget {
  final int? sample;
  const ReadingPanel({required this.sample, super.key});

  @override
  Widget build(BuildContext context) => Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(sample == null ? 'Sem leitura' : '$sample %'),
          ReadingGraph(sample: sample),
        ],
      );
}

class ReadingGraph extends StatelessWidget {
  final int? sample;
  const ReadingGraph({required this.sample, super.key});

  @override
  Widget build(BuildContext context) =>
      LinearProgressIndicator(value: (sample ?? 0) / 100);
}
