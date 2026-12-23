import React, { useEffect, useState } from "react";
import { View, Text, TextInput, Button, FlatList, AppRegistry } from "react-native";
import { NavigationContainer } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import AsyncStorage from "@react-native-async-storage/async-storage";

const Stack = createNativeStackNavigator();
function fahrenheit(sample) {
  return sample * 1.8 + 32;
}

export default function App() {
  return (
    <NavigationContainer>
      <Stack.Navigator initialRouteName="Home">
        <Stack.Screen name="Home" component={HomeScreen} />
        <Stack.Screen name="Menu" component={MenuScreen} />
        <Stack.Screen name="Readings" component={ReadingsScreen} />
        <Stack.Screen name="Details" component={DetailsScreen} />
        <Stack.Screen name="Chart" component={ChartScreen} />
        <Stack.Screen name="Report" component={ReportScreen} />
      </Stack.Navigator>
    </NavigationContainer>
  );
}

AppRegistry.registerComponent("InstrumentBench", () => App);

function HomeScreen({ navigation }) {
  return (
    <View>
      <Text style={{color: "#155e75", fontSize: 24}}>Simulated measurements</Text>
      <Button title="Menu" onPress={() => navigation.navigate("Menu")} />
    </View>
  );
}

function MenuScreen({ navigation }) {
  return (
    <View>
      <Text>Instrument menu</Text>
      <Button title="Readings" onPress={() => navigation.navigate("Readings")} />
    </View>
  );
}

function ReadingsScreen({ navigation }) {
  const [query, setQuery] = useState("");
  const samples = ["0 °C", "20 °C", "100 °C"].filter(item => item.includes(query));
  return (
    <View>
      <Text>Readings</Text>
      <TextInput placeholder="Find a reading" value={query} onChangeText={setQuery} />
      <FlatList data={samples} renderItem={({item}) => <Text>{item}</Text>} />
      <Button title="Details" onPress={() => navigation.navigate("Details")} />
    </View>
  );
}

function DetailsScreen({ navigation }) {
  const [reading, setReading] = useState("20");
  const [output, setOutput] = useState("");
  function convert() {
    const n = Number(reading);
    if (!reading.trim() || !Number.isFinite(n) || n < -273.15 || n > 10000) {
      setOutput("Invalid reading");
      return;
    }
    const result = fahrenheit(n) + " °F";
    setOutput(result);
    AsyncStorage.setItem("reading", result);
  }
  return (
    <View>
      <Text>Degrees Celsius</Text>
      <TextInput value={reading} onChangeText={setReading} />
      <Button title="Convert" onPress={convert} />
      <Text>{output}</Text>
      <Button title="Chart" onPress={() => navigation.navigate("Chart")} />
    </View>
  );
}

function ChartScreen({ navigation }) {
  return (
    <View>
      <Text>Chart</Text>
      <View accessibilityRole="progressbar" style={{width: "20%", height: 12, backgroundColor: "#155e75"}} />
      <Button title="Report" onPress={() => navigation.navigate("Report")} />
    </View>
  );
}

function ReportScreen({ navigation }) {
  const [saved, setSaved] = useState("");
  useEffect(() => { AsyncStorage.getItem("reading").then(value => setSaved(value || "No saved reading")); }, []);
  return (
    <View>
      <Text>Report</Text>
      <Text>{saved}</Text>
      <Button title="Home" onPress={() => navigation.navigate("Home")} />
    </View>
  );
}
