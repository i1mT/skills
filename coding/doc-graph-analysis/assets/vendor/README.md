# Graph libraries

`graph-libraries.js` bundles Cytoscape.js 3.35.0, cytoscape-fcose 2.2.0, cose-base 2.2.0, layout-base 2.0.1, and d3-hierarchy 3.1.3. The report embeds the bundle to work offline. Each upstream license is included here.

To rebuild, install the pinned packages in a temporary directory, write the entry below to `entry.js` in that directory, and run its local esbuild from there.

```sh
npm install --save-exact cytoscape@3.35.0 cytoscape-fcose@2.2.0 cose-base@2.2.0 layout-base@2.0.1 d3-hierarchy@3.1.3 esbuild@0.27.4
./node_modules/.bin/esbuild entry.js --bundle --format=iife --global-name=DocGraphLibraries --minify --legal-comments=inline --outfile=graph-libraries.js
node -e 'const fs = require("node:fs"); const path = "graph-libraries.js"; fs.writeFileSync(path, fs.readFileSync(path, "utf8").replace(/[ \t]+$/gm, ""));'
```

```js
import cytoscape from 'cytoscape';
import fcose from 'cytoscape-fcose';
import { hierarchy, tree } from 'd3-hierarchy';

cytoscape.use(fcose);
export { cytoscape, hierarchy, tree };
```
