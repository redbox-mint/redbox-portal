// The source directory also contains shared code and generated output without Angular targets.
const { projects } = require('../../angular/angular.json');
const target = process.argv[2];
const prefix = '@researchdatabox/';
for (const [name, project] of Object.entries(projects)) {
  const targets = project.architect ?? project.targets ?? {};
  if (name.startsWith(prefix) && targets[target]) console.log(name.slice(prefix.length));
}
