// pinboard bootstrap. Wires the subsystems together once the DOM is ready.
const app = document.getElementById('app');

export function main() {
  if (!app) throw new Error('pinboard: #app missing');
  // Subsystems are attached in later units: state → tabs → board → draw.
}

main();
