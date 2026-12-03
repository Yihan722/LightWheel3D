import assert from 'node:assert/strict';
import fs from 'node:fs';

const app=fs.readFileSync('app/src/main/assets/app.js','utf8');
const activity=fs.readFileSync('app/src/main/java/com/wapaper/lightwheel/MainActivity.java','utf8');
const start=app.indexOf('async function openEntry(');
const end=app.indexOf('// Create compact local previews',start);
assert.ok(start>=0&&end>start);
const open=app.slice(start,end);

// Model opening should not synchronously query every SAF document in the
// recent history when the relevant entry is already in memory.
assert.match(open,/let entry=models\.find\(m=>m\.id===id\)/);
assert.match(open,/if\(!entry\)\s*\{\s*await refreshLibrary\(false\)/);
assert.equal((open.match(/await refreshLibrary\(false\)/g)||[]).length,1);
assert.ok(!/currentId=id;\s*await refreshLibrary\(false\)/.test(open));

// Expensive Box3.setFromObject on skinned models once rather than 4x.
assert.equal((open.match(/\.setFromObject\(parsed\.obj\)/g)||[]).length,1);
assert.match(open,/fitCamera\(modelBox\)/);
assert.match(open,/updateInfo\(entry,currentModel,parsed\.animations\|\|\[\],modelBox\)/);
assert.match(open,/cacheModelThumbnail\(id,currentModel,modelBox\)/);
assert.match(open,/if\(!entry\.hasThumbnail\|\|refreshPreview\)/);
assert.match(app,/function makeThumbnailCamera\(model,precomputedBounds=null\)/);
assert.match(app,/function refreshLibrary\(showMissingAlert=true\)/);

// Native bridge verifies missing file paths on explicit refresh, but avoids
// repeatedly opening all NAS-backed file descriptors on ordinary UI updates.
assert.match(activity,/@JavascriptInterface public String library\(\) \{ return libraryData\(true\); \}/);
assert.match(activity,/@JavascriptInterface public String libraryCached\(\) \{ return libraryData\(false\); \}/);
assert.match(activity,/readableCache\.getOrDefault\(id, true\)/);
assert.match(app,/Native\.libraryCached\(\)/);

// Multiple asynchronous model opens must not let an earlier parse replace
// the last selected model. Failed loads must leave the prior model intact.
assert.match(open,/const sequence=\+\+latestOpenSequence/);
assert.match(open,/pendingLoadController\?\.abort\(\)/);
assert.match(open,/signal:controller\.signal/);
assert.match(open,/if\(sequence!==latestOpenSequence\)/);
assert.match(open,/disposeModelResources\(parsed\.obj\)/);
assert.ok(open.indexOf('clearModel();')<open.indexOf('currentId=id;'),
  'only a successful load should update the active model ID');
assert.ok(open.indexOf('const parsed=await parseModel')<open.indexOf('clearModel();'),
  'model should not be removed until its replacement parses successfully');
assert.match(activity,/getPackageManager\(\)\.getPackageInfo\(getPackageName\(\), 0\)\.versionName/);
assert.ok(!activity.includes('return "1.10";'),
  'native version must not stay hardcoded to a long-obsolete release');

// A pure camera orbit keeps OrbitControls.target unchanged. It must not
// rebuild the 2048px directional shadow projection every damping frame.
assert.match(app,/const lastLightTarget=controls\.target\.clone\(\)/);
assert.match(app,/if\(!lastLightTarget\.equals\(controls\.target\)\)/);
assert.ok(!app.includes("controls.addEventListener('change',()=>{refreshPov(); updateLight();});"),
  'camera orbit should not force a shadow frustum refresh');
assert.match(app,/\$\('viewFps'\)\.textContent/);
assert.match(app,/renderer\.shadowMap\.autoUpdate\s*=\s*false/,
  'static scenes should reuse shadow map across orbit frames');
assert.match(app,/if\(renderDirtyFrames>0\)/,
  'static views should stop unnecessary render calls');
assert.match(app,/if\(hasAnimation\|\|cpuDeforming\)renderer\.shadowMap\.needsUpdate=true/,
  'animated or CPU-edited meshes must refresh their dynamic shadows');
assert.match(app,/const RENDER_CAPS\s*=\s*\{speed:1,balanced:1\.5,high:2\}/,
  'render resolution should be configurable without changing mesh geometry');
const html=fs.readFileSync('app/src/main/assets/index.html','utf8');
assert.match(html,/id="renderQuality"/,
  'quality setting should be available in the UI');
assert.match(app,/renderer\.setPixelRatio\(Math\.min\(window\.devicePixelRatio\|\|1,RENDER_CAPS\[value\]\)\)/);
console.log('PASS: cached shadow map, on-demand rendering, selectable DPR, and optimized model loading');
