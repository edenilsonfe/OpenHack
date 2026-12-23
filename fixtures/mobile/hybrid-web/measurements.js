// The file is input for static analysis. It is never executed by the analyzer.
function fahrenheit(sample) {
  return sample * 1.8 + 32;
}

function filterReadings() {
  const query = document.querySelector("input").value;
  for (const row of document.querySelectorAll("li")) row.hidden = !row.textContent.includes(query);
}

function convert() {
  const raw = document.getElementById("reading").value.trim();
  const result = document.getElementById("output");
  const sample = Number(raw);
  if (!raw || !Number.isFinite(sample) || sample < -273.15 || sample > 10000) {
    result.textContent = "Invalid reading";
    return;
  }
  result.textContent = fahrenheit(sample) + " °F";
  localStorage.setItem("reading", result.textContent);
}

const saved = document.getElementById("history");
if (saved) saved.textContent = localStorage.getItem("reading") || "No saved reading";
