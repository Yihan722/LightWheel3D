import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { MTLLoader } from 'three/addons/loaders/MTLLoader.js';
import { TGALoader } from 'three/addons/loaders/TGALoader.js';
import { ElasticPull } from './elastic.js';

const $ = id => document.getElementById(id);
const HOST = 'https://appassets.androidplatform.net';
const angle = n => THREE.MathUtils.degToRad(n);
const clamp = (n, a, b) => Math.min(b, Math.max(a, n));

let currentId = null;
let currentModel = null;
let mixer = null;
let latestOpenSequence = 0;
let pendingLoadController = null;
let models = [];
let radius = 1;
let bounds = new THREE.Box3();
let wheelAzimuth = 45;
let lightElevation = 35;
const alertedMissingIds = new Set();
let timer;
let thumbnailTimer = null;
let lightSaveTimer = null;
const LIGHT_SETTINGS_KEY = 'lightwheel3d-light-settings-v1';
const RENDER_QUALITY_KEY = 'lightwheel3d-render-quality-v1';
const RENDER_CAPS = {speed:1,balanced:1.5,high:2};
let renderQuality = 'balanced';
try {
  const saved = localStorage.getItem(RENDER_QUALITY_KEY);
  if(Object.hasOwn(RENDER_CAPS,saved))renderQuality=saved;
} catch(e) {console.warn('Render quality preference unreadable',e);}
$('renderQuality').value=renderQuality;

const scene = new THREE.Scene();
scene.background = new THREE.Color('#0e131c');
const camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 0.01, 4000);
camera.position.set(3, 1.4, 4);
const renderer = new THREE.WebGLRenderer({antialias:true, alpha:false, preserveDrawingBuffer:true, powerPreference:'high-performance'});
renderer.setPixelRatio(Math.min(window.devicePixelRatio||1,RENDER_CAPS[renderQuality]));
renderer.setSize(innerWidth, innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.3;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
// A camera orbit doesn't change light-space geometry. Reuse the existing
// shadow map until light, model, or shadow-casting geometry actually changes.
renderer.shadowMap.autoUpdate = false;
renderer.shadowMap.needsUpdate = true;
let renderDirtyFrames=12;
function invalidateView(frames=3){
  renderDirtyFrames=Math.max(renderDirtyFrames,frames);
}
function invalidateShadows(){
  renderer.shadowMap.needsUpdate=true;
  invalidateView();
}
$('renderQuality').onchange=e=>{
  const value=e.target.value;
  if(!Object.hasOwn(RENDER_CAPS,value))return;
  renderQuality=value;
  try{localStorage.setItem(RENDER_QUALITY_KEY,value);}catch(_){}
  renderer.setPixelRatio(Math.min(window.devicePixelRatio||1,RENDER_CAPS[value]));
  renderer.setSize(innerWidth,innerHeight);
  invalidateView(12);
};
$('canvasArea').appendChild(renderer.domElement);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.075;
controls.minDistance = 0.015;
controls.maxDistance = 100000;
controls.screenSpacePanning = true;
controls.enablePan = true;
controls.target.set(0,0,0);
controls.update();

const elastic = new ElasticPull(renderer.domElement,camera,controls,()=>currentModel,toast);
elastic.setFastGrab($('elasticFast').checked);
$('elasticFast').onchange=e=>{
  elastic.setFastGrab(e.target.checked);
  toast(e.target.checked?'빠른 잡기: 접촉한 메시만 국소적으로 변형합니다.':
    '정밀 잡기: 연결된 메시 경계도 계산합니다.',2600);
};
const elasticToggle=$('elasticToggle');
elasticToggle.onclick=()=>{
  elastic.setEnabled(!elastic.enabled);
  elasticToggle.textContent=elastic.enabled?'탄성 잡아당기기: 켜짐':'탄성 잡아당기기: 꺼짐';
  elasticToggle.setAttribute('aria-pressed',String(elastic.enabled));
  elasticToggle.classList.toggle('primary',elastic.enabled);
  toast(elastic.enabled?'화면을 스와이프하여 잡아당기세요. 계산 전에 손을 떼도 스와이프가 반영됩니다.':'일반 회전·이동 모드로 전환했습니다.',3200);
};
$('elasticRadius').oninput=e=>{
  const v=Number(e.target.value);
  elastic.setRadius((v/65)*0.38);
  $('elasticRadiusVal').textContent=v+'px';
};
$('elasticStrength').oninput=e=>{
  const v=Number(e.target.value);
  elastic.setStrength(v/100);
  $('elasticStrengthVal').textContent=(v/100).toFixed(1)+'×';
};

const hemisphere = new THREE.HemisphereLight(0xeaf7ff, 0x35404c, 0.7);
scene.add(hemisphere);
const keyLight = new THREE.DirectionalLight('#ffffff', 2.0);
keyLight.castShadow = true;
keyLight.shadow.mapSize.set(2048, 2048);
keyLight.shadow.bias = -0.00035;
keyLight.shadow.normalBias = 0.015;
keyLight.shadow.camera.near = 0.1;
keyLight.shadow.camera.far = 300;
scene.add(keyLight, keyLight.target);
const grid = new THREE.GridHelper(10, 20, '#48677b', '#304458');
grid.visible = false;
scene.add(grid);
const ground = new THREE.Mesh(new THREE.PlaneGeometry(10,10),new THREE.ShadowMaterial({opacity:0.26, transparent:true}));
ground.rotation.x = -Math.PI/2;
ground.receiveShadow = true;
scene.add(ground);

function toast(msg, ms=2600){
  $('notice').textContent = msg;
  $('notice').classList.add('show');
  clearTimeout(timer);
  timer = setTimeout(()=>$('notice').classList.remove('show'),ms);
}

function updateLight(){
  const theta = angle(wheelAzimuth), phi = angle(lightElevation);
  const r = Math.max(radius * 5, 5);
  const p = controls.target;
  keyLight.position.set(p.x + r*Math.sin(theta)*Math.cos(phi),p.y + r*Math.sin(phi),p.z + r*Math.cos(theta)*Math.cos(phi));
  keyLight.target.position.copy(p);
  keyLight.target.updateMatrixWorld();
  keyLight.shadow.camera.near = Math.max(0.05,radius*0.02);
  keyLight.shadow.camera.far = Math.max(20,radius*15);
  const range = Math.max(radius*2.1,0.5);
  const sc = keyLight.shadow.camera;
  sc.left = -range; sc.right = range; sc.top = range; sc.bottom = -range;
  sc.updateProjectionMatrix();
  invalidateShadows();
  const cx=66,cy=66,pr=54;
  const markerX=cx + pr*Math.sin(theta), markerY=cy-pr*Math.cos(theta);
  $('tick').style.left=`${markerX}px`;
  $('tick').style.top=`${markerY}px`;
  $('azValue').textContent=`방위 ${String(Math.round(wheelAzimuth)).padStart(3,'0')}°`;
  $('angleValue').textContent=`${lightElevation>=0?'+':''}${lightElevation}°`;
  $('lightElev').value=lightElevation;
}
function setAzimuthFromPointer(e){
  const rect=$('lightWheel').getBoundingClientRect();
  const x=e.clientX-rect.left-rect.width/2, y=e.clientY-rect.top-rect.height/2;
  wheelAzimuth=(Math.round(THREE.MathUtils.radToDeg(Math.atan2(x,-y)))+360)%360;
  updateLight();
  scheduleLightSave();
}
let wheelDragging=false;
$('wheelRing').addEventListener('pointerdown',e=>{
  wheelDragging=true; $('wheelRing').setPointerCapture(e.pointerId);
  setAzimuthFromPointer(e); e.preventDefault();
});
$('wheelRing').addEventListener('pointermove',e=>{if(wheelDragging){setAzimuthFromPointer(e);e.preventDefault();}});
$('wheelRing').addEventListener('pointerup',()=>wheelDragging=false);
$('wheelRing').addEventListener('pointercancel',()=>wheelDragging=false);
$('lightElev').addEventListener('input',e=>{lightElevation=Number(e.target.value);updateLight();scheduleLightSave();});

function refreshPov(){
  const v=camera.position.clone().sub(controls.target);
  if(v.lengthSq()<1e-12)return;
  const d=Math.round(THREE.MathUtils.radToDeg(Math.asin(clamp(v.y/v.length(),-1,1))));
  $('pov').value=d;
  $('povVal').textContent=`${d>=0?'+':''}${d}°`;
}
// OrbitControls fires "change" on every rotation/damping frame. Pure orbit
// changes camera orientation, NOT its target. Updating the directional-light
// shadow frustum on each orbit was forcing unnecessary 2048px shadow updates.
const lastLightTarget=controls.target.clone();
controls.addEventListener('change',()=>{
  invalidateView();
  refreshPov();
  if(!lastLightTarget.equals(controls.target)){
    lastLightTarget.copy(controls.target);
    updateLight();
  }
});
$('fov').addEventListener('input',e=>{
  camera.fov=Number(e.target.value);
  camera.updateProjectionMatrix();
  $('fovVal').textContent=`${camera.fov}°`;
  invalidateView();
});
$('pov').addEventListener('input',e=>{
  const elev=angle(Number(e.target.value));
  const diff=camera.position.clone().sub(controls.target);
  const dist=Math.max(0.01,diff.length());
  const az=Math.atan2(diff.x,diff.z);
  camera.position.set(controls.target.x+dist*Math.cos(elev)*Math.sin(az),controls.target.y+dist*Math.sin(elev),controls.target.z+dist*Math.cos(elev)*Math.cos(az));
  camera.lookAt(controls.target);
  controls.update();
});

function dolly(factor){
  const offset=camera.position.clone().sub(controls.target).multiplyScalar(factor);
  camera.position.copy(controls.target).add(offset);
  controls.update();
}
$('zoomIn').onclick=()=>dolly(0.8);
$('zoomOut').onclick=()=>dolly(1.25);
$('fit').onclick=()=>fitCamera();

function pan(dx,dy){
  const right = new THREE.Vector3(1,0,0).applyQuaternion(camera.quaternion);
  const up = new THREE.Vector3(0,1,0).applyQuaternion(camera.quaternion);
  const offset=right.multiplyScalar(dx).add(up.multiplyScalar(dy)).multiplyScalar(camera.position.distanceTo(controls.target)*0.08);
  camera.position.add(offset);
  controls.target.add(offset);
  controls.update();
}
$('panLeft').onclick=()=>pan(-1,0);
$('panRight').onclick=()=>pan(1,0);
$('panUp').onclick=()=>pan(0,1);
$('panDown').onclick=()=>pan(0,-1);

function saveLightSettings() {
  try {
    localStorage.setItem(LIGHT_SETTINGS_KEY, JSON.stringify({
      azimuth:wheelAzimuth, elevation:lightElevation,
      directional:keyLight.intensity, ambient:hemisphere.intensity,
      color:'#'+keyLight.color.getHexString(),
      shadows:$('shadows').checked,
      forceLit:$('forceLit').checked
    }));
  } catch(e) { console.warn('Light settings could not be saved:',e); }
}
function scheduleLightSave(){
  clearTimeout(lightSaveTimer);
  lightSaveTimer=setTimeout(()=>{lightSaveTimer=null;saveLightSettings();},120);
}
function restoreLightSettings(){
  let settings;
  try { settings=JSON.parse(localStorage.getItem(LIGHT_SETTINGS_KEY)||'null'); }
  catch(e) { console.warn('Light settings could not be read:',e); return; }
  if(!settings||typeof settings!=='object')return;
  function savedNumber(value,fallback,min,max){
    return typeof value==='number' && Number.isFinite(value)
      ? clamp(value,min,max) : fallback;
  }
  wheelAzimuth=((savedNumber(settings.azimuth,wheelAzimuth,0,360)%360)+360)%360;
  lightElevation=savedNumber(settings.elevation,lightElevation,-85,85);
  keyLight.intensity=savedNumber(settings.directional,keyLight.intensity,0,6);
  hemisphere.intensity=savedNumber(settings.ambient,hemisphere.intensity,0,3);
  if(typeof settings.color==='string' && /^#[0-9a-fA-F]{6}$/.test(settings.color)){
    keyLight.color.set(settings.color);
  }
  if(typeof settings.shadows==='boolean')$('shadows').checked=settings.shadows;
  if(typeof settings.forceLit==='boolean')$('forceLit').checked=settings.forceLit;
  $('keyIntensity').value=keyLight.intensity;
  $('keyIntensityVal').textContent=keyLight.intensity.toFixed(1);
  $('ambient').value=hemisphere.intensity;
  $('ambientVal').textContent=hemisphere.intensity.toFixed(1);
  $('lightColor').value='#'+keyLight.color.getHexString();
  keyLight.castShadow=$('shadows').checked;
  renderer.shadowMap.enabled=$('shadows').checked;
  ground.visible=$('shadows').checked;
  updateLight();
}
window.addEventListener('pagehide',()=>{clearTimeout(lightSaveTimer);saveLightSettings();});
document.addEventListener('visibilitychange',()=>{
  if(document.hidden){clearTimeout(lightSaveTimer);saveLightSettings();}
});
$('keyIntensity').addEventListener('input',e=>{
  keyLight.intensity=Number(e.target.value);
  invalidateView();
  $('keyIntensityVal').textContent=keyLight.intensity.toFixed(1);
  scheduleLightSave();
});
$('ambient').addEventListener('input',e=>{
  hemisphere.intensity=Number(e.target.value);
  invalidateView();
  $('ambientVal').textContent=hemisphere.intensity.toFixed(1);
  scheduleLightSave();
});
$('lightColor').addEventListener('input',e=>{
  keyLight.color.set(e.target.value);
  invalidateView();
  scheduleLightSave();
});
$('shadows').onchange=e=>{
  keyLight.castShadow=e.target.checked;
  ground.visible=e.target.checked;
  renderer.shadowMap.enabled=e.target.checked;
  invalidateShadows();
  scheduleLightSave();
};
$('grid').onchange=e=>{grid.visible=e.target.checked;invalidateView();};
$('forceLit').onchange=()=>{
  scheduleLightSave();
  if(currentId){toast('조명 적용 설정 변경: 모델을 다시 불러옵니다');openEntry(currentId);}
};

function fitCamera(precomputedBounds=null){
  if(!currentModel) {controls.target.set(0,0,0);camera.position.set(3,1.4,4);controls.update();return;}
  const box=precomputedBounds || new THREE.Box3().setFromObject(currentModel);
  const center=box.getCenter(new THREE.Vector3());
  const size=box.getSize(new THREE.Vector3());
  radius=Math.max(size.length()*0.5,0.005);
  const fov=angle(camera.fov);
  const dist=radius / Math.sin(Math.max(0.1,fov/2)) * 1.28;
  const az=angle(30), elev=angle(18);
  controls.target.copy(center);
  camera.position.set(center.x+dist*Math.cos(elev)*Math.sin(az),center.y+dist*Math.sin(elev),center.z+dist*Math.cos(elev)*Math.cos(az));
  camera.near=Math.max(radius/2000,0.00001);
  camera.far=Math.max(radius*1000,5);
  camera.updateProjectionMatrix();
  controls.minDistance=Math.max(radius*0.008,0.00001);
  controls.maxDistance=Math.max(radius*200,10);
  controls.update();
  grid.scale.setScalar(Math.max(0.1,radius*0.5));
  grid.position.set(center.x,box.min.y-radius*0.002,center.z);
  ground.scale.setScalar(Math.max(0.1,radius*0.6));
  ground.position.set(center.x,box.min.y-radius*0.0025,center.z);
  ground.visible=$('shadows').checked;
  updateLight();
}

function disposeModelResources(root){
  if(!root)return;
  const geometries=new Set(), materials=new Set(), textures=new Set();
  root.traverse(o=>{
    if(o.geometry) geometries.add(o.geometry);
    for(const m of (Array.isArray(o.material)?o.material:[o.material])){
      if(!m)continue;
      materials.add(m);
      for(const val of Object.values(m))if(val?.isTexture)textures.add(val);
    }
  });
  for(const g of geometries)g.dispose();
  for(const m of materials)m.dispose();
  for(const t of textures)t.dispose();
}
function clearModel(){
  elastic.abort();
  elastic.lastPreparationTiming=null;
  if(!currentModel)return;
  // Cached GPU variants must be released before their source geometry.
  elastic.disposeModel(currentModel);
  scene.remove(currentModel);
  invalidateShadows();
  disposeModelResources(currentModel);
  currentModel=null;
  mixer=null;
}

function forceLighting(root){
  root.traverse(o=>{
    if(o.isLight){o.visible=false;return;}
    if(!o.isMesh) return;
    o.castShadow=true;
    o.receiveShadow=true;
    if(o.geometry?.getAttribute('position') && !o.geometry.getAttribute('normal')) o.geometry.computeVertexNormals();
    if(!$('forceLit').checked) return;
    const convert=m=>{
      if(!m?.isMeshBasicMaterial) return m;
      const lit=new THREE.MeshStandardMaterial({name:m.name,color:m.color?.clone()||0xffffff,
        map:m.map,alphaMap:m.alphaMap,side:m.side,opacity:m.opacity,transparent:m.transparent,
        alphaTest:m.alphaTest,depthWrite:m.depthWrite,wireframe:m.wireframe,
        metalness:0,roughness:0.83});
      // Preserve imported tint/UV/alpha; only change the material lighting model.
      return lit;
    };
    if(Array.isArray(o.material))o.material=o.material.map(convert);
    else o.material=convert(o.material);
  });
}

function fileUrl(id){return `${HOST}/file/${encodeURIComponent(id)}`;}
function siblingRoot(id){return `${HOST}/sibling/${encodeURIComponent(id)}/`;}
function safeRelativePath(text){
  // Do not encode slashes as part of one segment: Android's request handler traverses the SAF tree.
  return String(text).replaceAll('\\','/').split('/').filter(Boolean).map(encodeURIComponent).join('/');
}
function assetManager(id){
  const base=siblingRoot(id);
  const manager=new THREE.LoadingManager();
  manager.addHandler(/\.tga($|\?)/i, new TGALoader(manager));
  manager.onError=url=>console.warn('Failed texture/external asset:',url);
  // A delayed OBJ/FBX texture can arrive after the idle render budget is
  // exhausted. Invalidate the view once the external loading manager settles.
  manager.onLoad=()=>invalidateView(8);
  manager.setURLModifier(url=>{
    if(typeof window.__previewAsset==='function')return window.__previewAsset(id,url);
    if(/^(blob:|data:)/i.test(url))return url;
    if(url.startsWith(base))return url;
    // FBX may contain absolute Windows paths; the Android side searches the selected folder by basename.
    const normalized=url.replace(/\\/g,'/');
    if(normalized.startsWith(HOST+'/sibling/')) return normalized;
    if(/^https?:\/\//i.test(normalized))return base+safeRelativePath(normalized.split('/').pop());
    if(/^[a-z]:\//i.test(normalized))return base+safeRelativePath(normalized.split('/').pop());
    return base+safeRelativePath(normalized);
  });
  return manager;
}

async function parseModel(entry,buffer){
  const ext=entry.name.split('.').pop().toLowerCase();
  const manager=assetManager(entry.id);
  const root=siblingRoot(entry.id);
  if(ext==='glb'){
    const loader=new GLTFLoader(manager);
    return await new Promise((resolve,reject)=>loader.parse(buffer,root, gltf=>resolve({obj:gltf.scene,animations:gltf.animations||[]}),reject));
  }
  if(ext==='fbx'){
    const loader=new FBXLoader(manager);
    const obj=loader.parse(buffer,root);
    return {obj,animations:obj.animations||[]};
  }
  if(ext==='obj'){
    const text=new TextDecoder('utf-8').decode(buffer);
    const loader=new OBJLoader(manager);
    const refs=[...text.matchAll(/^\s*mtllib\s+(.+)$/gmi)].map(x=>x[1].trim());
    if(refs.length){
      try {
        const mtlTexts=await Promise.all(refs.map(async name=>{
          const response=await fetch(root+safeRelativePath(name));
          if(!response.ok) throw new Error(`MTL 파일 누락: ${name}`);
          return response.text();
        }));
        const mtlLoader=new MTLLoader(manager);
        mtlLoader.setResourcePath(root);
        const materials=mtlLoader.parse(mtlTexts.join('\n'),root);
        materials.preload();
        loader.setMaterials(materials);
      } catch(e) {
        console.warn('MTL could not be read:',e);
        toast('OBJ의 외부 재질(MTL)을 읽지 못했습니다. 정보 탭에서 자료 폴더를 연결하세요.',5000);
      }
    }
    return {obj:loader.parse(text),animations:[]};
  }
  throw new Error('지원하지 않는 형식: '+ext);
}

function updateInfo(entry,object,animations,precomputedBounds=null){
  let meshCount=0,triangles=0,materialCount=0;
  object.traverse(o=>{
    if(!o.isMesh)return;
    meshCount++;
    materialCount+=Array.isArray(o.material)?o.material.length:1;
    const g=o.geometry;
    if(g?.index)triangles+=Math.floor(g.index.count/3);
    else if(g?.getAttribute('position'))triangles+=Math.floor(g.getAttribute('position').count/3);
  });
  const size=(precomputedBounds || bounds.setFromObject(object)).getSize(new THREE.Vector3());
  $('detail').innerHTML=`<b style="color:#d3f6fa">${escapeHtml(entry.name)}</b><br>`+
    `메시 ${meshCount.toLocaleString()}개 · 삼각형 ${triangles.toLocaleString()}개<br>`+
    `재질 ${materialCount.toLocaleString()}개 · 애니메이션 ${animations.length}개<br>`+
    `크기 ${size.x.toFixed(2)} × ${size.y.toFixed(2)} × ${size.z.toFixed(2)}<br>`+
    `경로: ${escapeHtml(entry.path||entry.uri)}<br>`+
    `외부 자료: ${escapeHtml(entry.folderPath||'폴더 미연결 (GLB 내장 텍스처에는 불필요)')}`;
}
function escapeHtml(s){return String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}

async function openEntry(id,{refreshPreview=false}={}){
  const sequence=++latestOpenSequence;
  // Abort an obsolete network/SAF fetch; parsing already in progress cannot
  // be canceled, so its result is checked and disposed below.
  pendingLoadController?.abort();
  const controller=new AbortController();
  pendingLoadController=controller;
  const totalStart=performance.now();
  // The recent-file list was already read at startup or on a file pick.
  // Refreshing it again invokes synchronous SAF openFileDescriptor probes
  // for *every* history item; this is particularly expensive on NAS/Drive.
  let entry=models.find(m=>m.id===id);
  if(!entry){
    await refreshLibrary(false);
    entry=models.find(m=>m.id===id);
  }
  if(sequence!==latestOpenSequence)return;
  if(!entry){
    if(pendingLoadController===controller)pendingLoadController=null;
    return;
  }
  if(!entry.exists){
    if(pendingLoadController===controller)pendingLoadController=null;
    alert(`저장된 파일 경로를 찾을 수 없습니다.\n\n${entry.name}\n${entry.path||entry.uri}\n\n목록의 '재연결'로 새 경로를 지정하세요.`);
    showTab('recent');return;
  }
  toast(`${entry.name} 불러오는 중...`,4500);
  try{
    const result=await fetch(fileUrl(id),{
      cache:'no-store',signal:controller.signal
    });
    if(sequence!==latestOpenSequence)return;
    if(!result.ok)throw new Error('저장된 파일을 읽을 수 없습니다 (HTTP '+result.status+')');
    const arrayBuffer=await result.arrayBuffer();
    if(sequence!==latestOpenSequence)return;
    const fetchedAt=performance.now();
    const parsed=await parseModel(entry,arrayBuffer);
    if(sequence!==latestOpenSequence){
      // A second model was requested while the first loader was decoding.
      // It must not replace the newer model or retain decoded GPU resources.
      disposeModelResources(parsed.obj);
      return;
    }
    const parsedAt=performance.now();
    // Compute expensive skinned/world bounds only once. The old load path
    // called Box3.setFromObject 3x (validation, camera fit, info), plus
    // another call a moment later for thumbnail framing.
    if(!parsed.obj)throw new Error('표시할 메시가 없는 모델입니다');
    const modelBox=new THREE.Box3().setFromObject(parsed.obj);
    if(modelBox.isEmpty())throw new Error('표시할 메시가 없는 모델입니다');
    clearModel();
    currentId=id;
    $('modelTag').textContent=entry.name;
    currentModel=parsed.obj;
    forceLighting(currentModel);
    scene.add(currentModel);
    invalidateShadows();
    if(parsed.animations?.length){
      mixer=new THREE.AnimationMixer(currentModel);
      mixer.clipAction(parsed.animations[0]).play();
    }
    fitCamera(modelBox);
    // Populate triangle broadphase in small idle slices *after* the model is
    // already visible. Nothing is built synchronously while loading files.
    elastic.warmup(currentModel);
    updateInfo(entry,currentModel,parsed.animations||[],modelBox);
    if(!entry.hasThumbnail||refreshPreview)cacheModelThumbnail(id,currentModel,modelBox);
    const finishedAt=performance.now();
    const readMs=Math.round(fetchedAt-totalStart);
    const parseMs=Math.round(parsedAt-fetchedAt);
    const setupMs=Math.round(finishedAt-parsedAt);
    const totalMs=Math.round(finishedAt-totalStart);
    $('detail').insertAdjacentHTML('beforeend',
      `<br><span style="color:#8cb9c6">로드 ${totalMs}ms (파일 ${readMs} / 파싱 ${parseMs} / 장면 ${setupMs})</span>`);
    console.info('[LightWheel3D] Load timings (ms)',{name:entry.name,totalMs,readMs,parseMs,setupMs});
    toast(`${entry.name} 로드 완료 · ${totalMs}ms`);
  } catch(e){
    if(sequence!==latestOpenSequence||e.name==='AbortError')return;
    console.error(e);
    toast(`불러오기 실패: ${e.message}`,6500);
    alert(`모델 로딩 실패: ${entry.name}\n\n${e.message}\n\nFBX의 일부 비표준 버전이나 GLB의 Draco/meshopt 압축은 지원되지 않을 수 있습니다.`);
  }finally{
    if(pendingLoadController===controller)pendingLoadController=null;
  }
}

// Create compact local previews of the 3D canvas, excluding all UI overlays.
// Preview framing is independent of the phone screen and current zoom.
// Fit the actual mesh bounds into a square with a small, consistent margin.
function makeThumbnailCamera(model,precomputedBounds=null) {
  const box=precomputedBounds || new THREE.Box3().setFromObject(model);
  if (box.isEmpty()) return null;
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  const radius = Math.max(size.length()*0.5, 0.000001);
  const direction = camera.position.clone().sub(controls.target);
  if (direction.lengthSq()<1e-12) direction.set(0.7,0.35,1);
  direction.normalize();

  const cam = new THREE.PerspectiveCamera(44, 1, 0.001, 10000);
  cam.up.copy(camera.up);
  cam.position.copy(center).add(direction);
  cam.lookAt(center);
  cam.updateMatrixWorld(true);

  const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld,0);
  const up = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld,1);
  const tanHalf=Math.tan(angle(cam.fov*0.5));
  const fill=0.90;
  const corner=new THREE.Vector3();
  let distance=radius*0.05;
  for(const x of [box.min.x,box.max.x]){
    for(const y of [box.min.y,box.max.y]){
      for(const z of [box.min.z,box.max.z]){
        corner.set(x,y,z).sub(center);
        distance=Math.max(distance,
          corner.dot(direction)+Math.abs(corner.dot(right))/(tanHalf*fill),
          corner.dot(direction)+Math.abs(corner.dot(up))/(tanHalf*fill));
      }
    }
  }
  distance=Math.max(distance*1.02,radius*0.1,0.00001);
  cam.position.copy(center).addScaledVector(direction,distance);
  cam.near=Math.max(0.000001,Math.min(radius*0.001,(distance-radius)*0.1));
  cam.far=Math.max(distance+radius*4,cam.near*1000);
  cam.updateProjectionMatrix();
  cam.updateMatrixWorld(true);
  return cam;
}

function cacheModelThumbnail(id,expectedModel,precomputedBounds=null){
  if(thumbnailTimer)clearTimeout(thumbnailTimer);
  if(typeof Native?.saveThumbnail!=='function')return;
  // Give asynchronously loaded materials time to settle.
  thumbnailTimer=setTimeout(()=>{
    thumbnailTimer=null;
    if(currentId!==id||currentModel!==expectedModel||elastic.isActive())return;
    const thumbCamera=makeThumbnailCamera(expectedModel,precomputedBounds);
    if(!thumbCamera)return;

    const side=256;
    const target=new THREE.WebGLRenderTarget(side,side,{depthBuffer:true,stencilBuffer:false});
    target.texture.colorSpace=THREE.SRGBColorSpace;
    const oldTarget=renderer.getRenderTarget();
    const viewport=new THREE.Vector4();
    const scissor=new THREE.Vector4();
    renderer.getViewport(viewport);
    renderer.getScissor(scissor);
    const scissorTest=renderer.getScissorTest();

    try{
      renderer.setRenderTarget(target);
      renderer.setViewport(0,0,side,side);
      renderer.setScissorTest(false);
      renderer.clear(true,true,true);
      renderer.render(scene,thumbCamera);
      const pixels=new Uint8Array(side*side*4);
      renderer.readRenderTargetPixels(target,0,0,side,side,pixels);
      const preview=document.createElement('canvas');
      preview.width=side;preview.height=side;
      const ctx=preview.getContext('2d',{alpha:false});
      if(!ctx)return;
      const image=ctx.createImageData(side,side);
      // WebGL's buffer starts at the lower-left corner.
      for(let y=0;y<side;y++){
        const from=(side-1-y)*side*4;
        image.data.set(pixels.subarray(from,from+side*4),y*side*4);
      }
      ctx.putImageData(image,0,0);
      Native.saveThumbnail(id,preview.toDataURL('image/jpeg',0.84));
    }catch(e){console.warn('Model preview capture failed:',e);}
    finally{
      renderer.setRenderTarget(oldTarget);
      renderer.setViewport(viewport);
      renderer.setScissor(scissor);
      renderer.setScissorTest(scissorTest);
      target.dispose();
    }
  },1600);
}

function showTab(name){
  document.querySelectorAll('.tab').forEach(t=>t.classList.toggle('active',t.dataset.tab===name));
  document.querySelectorAll('.tabView').forEach(v=>v.classList.toggle('active',v.id===name));
}
document.querySelectorAll('.tab').forEach(t=>t.onclick=()=>showTab(t.dataset.tab));
$('collapse').onclick=()=>{
  const c=$('panel').classList.toggle('collapsed');
  $('collapse').textContent=c?'＋':'−';
};
let startResize=null;
$('resizeGrip').addEventListener('pointerdown',e=>{
  e.preventDefault();e.stopPropagation();
  const p=$('panel');
  startResize={x:e.clientX,y:e.clientY,w:p.getBoundingClientRect().width,h:p.getBoundingClientRect().height};
  $('resizeGrip').setPointerCapture(e.pointerId);
});
$('resizeGrip').addEventListener('pointermove',e=>{
  if(!startResize)return;
  const w=clamp(startResize.w+e.clientX-startResize.x,212,innerWidth-24);
  const h=clamp(startResize.h+startResize.y-e.clientY,115,innerHeight-165);
  $('panel').style.width=w+'px';
  $('panel').style.height=h+'px';
});
for(const ev of ['pointerup','pointercancel'])$('resizeGrip').addEventListener(ev,()=>startResize=null);

async function refreshLibrary(showMissingAlert=true){
  try {
    // Only explicit verification or app resume needs filesystem probes.
    // UI-only refreshes reuse last-known readability without reopening every
    // remotely hosted document through Android's SAF provider.
    const raw=showMissingAlert||typeof Native.libraryCached!=='function'
      ? Native.library() : Native.libraryCached();
    models=JSON.parse(raw);
  }
  catch(e){toast('파일 목록을 불러올 수 없습니다: '+e.message,4500);models=[];}
  const container=$('recentList');container.replaceChildren();
  const missing=models.filter(m=>!m.exists);
  if(!models.length){
    const empty=document.createElement('div');empty.style.color='#8fa4b4';empty.textContent='아직 기록된 모델이 없습니다.';container.append(empty);
  }
  for(const entry of models){
    const card=document.createElement('div');card.className='history'+(entry.exists?'':' missing');
    const body=document.createElement('div');body.className='historyBody';
    const preview=document.createElement('button');preview.type='button';preview.className='thumbButton';
    preview.title=entry.exists?'미리보기 선택: 모델 열기':'경로 소실: 다시 연결';
    preview.onclick=()=>entry.exists?openEntry(entry.id):Native.relink(entry.id);
    const placeholder=document.createElement('span');placeholder.className='thumbPlaceholder';
    placeholder.textContent=entry.hasThumbnail?'이미지 로드 중':'3D';
    preview.append(placeholder);
    if(entry.hasThumbnail){
      const img=document.createElement('img');img.className='thumbImage';
      img.alt=entry.name+' 미리보기';
      img.loading='lazy';
      img.src=`${HOST}/thumb/${encodeURIComponent(entry.id)}?v=${entry.thumbnailVersion||0}`;
      img.onerror=()=>{img.remove();placeholder.textContent='3D';};
      preview.append(img);
    }
    const content=document.createElement('div');content.className='historyContent';
    const title=document.createElement('div');title.className='hname';title.textContent=(entry.exists?'▣ ':'⚠ ')+entry.name;
    const sub=document.createElement('div');sub.className='hsub';sub.textContent=entry.path||entry.uri;
    const state=document.createElement('div');state.className=entry.exists?'hsub':'lost';
    state.textContent=entry.exists?`${entry.size>=0?(entry.size/1048576).toFixed(2)+' MB':'파일'} · ${entry.folderPath?'자료 폴더 연결됨':'자료 폴더 미연결'}`:'경로 소실 · 다시 연결 필요';
    const actions=document.createElement('div');actions.className='btnrow';
    function makeButton(label,handler,extra=''){
      const b=document.createElement('button');b.className='btn '+extra;b.textContent=label;b.onclick=handler;actions.appendChild(b);
    }
    if(entry.exists)makeButton('바로 열기',()=>openEntry(entry.id),'primary');
    if(entry.exists)makeButton('미리보기 갱신',()=>{
      if(currentId===entry.id&&currentModel){
        const modelBox=new THREE.Box3().setFromObject(currentModel);
        cacheModelThumbnail(entry.id,currentModel,modelBox);
        toast('미리보기를 다시 생성합니다.');
      }else{
        openEntry(entry.id,{refreshPreview:true});
      }
    });
    makeButton(entry.exists?'경로 변경':'재연결',()=>Native.relink(entry.id));
    makeButton('폴더',()=>Native.pickFolder(entry.id));
    makeButton('삭제',()=>{
      if(confirm(`목록에서 '${entry.name}'을(를) 지울까요? 원본 파일은 삭제하지 않습니다.`))Native.forget(entry.id);
    },'danger');
    content.append(title,sub,state,actions);
    body.append(preview,content);card.append(body);container.appendChild(card);
  }
  const newlyMissing=missing.filter(m=>!alertedMissingIds.has(m.id));
  if(showMissingAlert && newlyMissing.length){
    for(const m of newlyMissing)alertedMissingIds.add(m.id);
    alert(`저장된 모델 ${newlyMissing.length}개 경로가 소실되었습니다.\n\n${newlyMissing.map(m=>'• '+m.name).join('\n')}\n\n목록 탭에서 '재연결'을 누르면 같은 항목으로 다시 지정할 수 있습니다.`);
    showTab('recent');
  }
  for(const m of models)if(m.exists)alertedMissingIds.delete(m.id);
  return models;
}
window.refreshLibrary=refreshLibrary;
window.nativeThumbnailSaved=async id=>{
  // The Android bridge completed its atomic write; show the saved preview.
  if(models.some(m=>m.id===id)) await refreshLibrary(false);
};
window.nativeModelChosen=async id=>{await refreshLibrary(false);await openEntry(id);};
window.nativeFolderChosen=async id=>{await refreshLibrary(false);if(currentId===id){toast('자료 폴더 연결 완료. 재질을 갱신합니다.');await openEntry(id);}};
$('chooseFile').onclick=() => Native.pickModel();
$('chooseFile2').onclick=() => Native.pickModel();
$('refresh').onclick=async()=>{await refreshLibrary(true);toast('파일 경로 검사 완료');};
$('folder').onclick=()=>{
  if(!currentId){toast('먼저 모델을 불러오세요');return;}
  Native.pickFolder(currentId);
};
$('snapshot').onclick=()=>{
  try {
    renderer.render(scene,camera);
    const png=renderer.domElement.toDataURL('image/png');
    if(typeof Native.saveImage==='function')Native.saveImage(png);
    else {
      const a=document.createElement('a');a.download='lightwheel-3d.png';a.href=png;a.click();
    }
  } catch(e){toast('화면 저장 실패: '+e.message,5000);}
};

function createDemo(){
  const surface=document.createElement('canvas');surface.width=128;surface.height=128;
  const ctx=surface.getContext('2d');
  ctx.fillStyle='#c4d7df';ctx.fillRect(0,0,128,128);
  ctx.fillStyle='#487f95';
  for(let y=0;y<4;y++)for(let x=0;x<4;x++)if((x+y)%2===0)ctx.fillRect(x*32,y*32,32,32);
  const tex=new THREE.CanvasTexture(surface);tex.colorSpace=THREE.SRGBColorSpace;
  const group=new THREE.Group();
  const cube=new THREE.Mesh(new THREE.BoxGeometry(1,1,1),new THREE.MeshStandardMaterial({map:tex,roughness:0.85}));
  cube.position.x=-0.62;cube.castShadow=true;cube.receiveShadow=true;
  const sphere=new THREE.Mesh(new THREE.SphereGeometry(0.52,40,24),new THREE.MeshStandardMaterial({color:'#c4cbd3',metalness:0.38,roughness:0.35}));
  sphere.position.set(0.65,0,0);sphere.castShadow=true;sphere.receiveShadow=true;
  group.add(cube,sphere);
  currentModel=group;
  scene.add(group);
  invalidateShadows();
  fitCamera();
  $('modelTag').textContent='조명 테스트 장면 · GLB/FBX/OBJ 파일을 여세요';
  $('detail').textContent='테스트 장면: 텍스처 큐브 + 금속 구. 두 재질에 동일한 조명 방향이 적용됩니다. 파일을 열면 테스트 장면은 사라집니다.';
}
restoreLightSettings();
createDemo();

const clock=new THREE.Clock();
let shownElasticTiming=null;
let lastElasticStatus='';
let shaderIdleFrames=0;
let lastShaderWarmupStatus='';
let frameCounter=0;
let fpsSampleStart=performance.now();
function draw(){
  requestAnimationFrame(draw);
  const dt=Math.min(0.05,clock.getDelta());
  const hasAnimation=!!(mixer&&!elastic.isActive());
  if(hasAnimation)mixer.update(dt);
  const wasDirect=!!elastic.direct;
  elastic.update(dt);
  const isDirect=!!elastic.direct;
  if(wasDirect!==isDirect)invalidateShadows();
  // CPU fallback modifies shadow-casting vertex positions. Animated models
  // also need fresh shadow maps. GPU-only brushes disable castShadow while
  // they move, so their shadows need only refresh on enter/exit.
  const cpuDeforming=elastic.parts.some(part=>!part.gpu);
  if(hasAnimation||cpuDeforming)renderer.shadowMap.needsUpdate=true;
  if(hasAnimation||elastic.isActive())invalidateView(1);
  const elasticStatus=elastic.preparing?
    (elastic.direct?'GPU 미리보기 작동 중 · 정확한 접점 보정 중':
      elastic.pendingReleased?'스와이프 입력 저장됨 · 표면 계산 중':
      !elastic.hitReady?'접점 탐색 중 · 손을 떼도 스와이프가 반영됩니다.':
      elastic.workerJob?'정밀 표면 분석 중':'접촉 영역 준비 중'):
    '';
  if(elasticStatus!==lastElasticStatus){
    lastElasticStatus=elasticStatus;
    $('elasticStatus').textContent=elasticStatus;
  }
  if(elastic.lastPreparationTiming&&
     elastic.lastPreparationTiming!==shownElasticTiming){
    shownElasticTiming=elastic.lastPreparationTiming;
    let out=document.getElementById('elasticPerformance');
    if(!out){
      out=document.createElement('div');
      out.id='elasticPerformance';
      out.style.cssText='color:#8cb9c6;margin-top:4px;font-size:11px';
      $('detail').appendChild(out);
    }
    const t=shownElasticTiming;
    out.textContent='마지막 접촉 준비 경과(대기 포함) '+t.totalMs+'ms (표면 '+t.pickMs+
      ' / 후보 '+t.scanMs+' / 연결 '+t.graphMs+
      ' / 메시 '+t.meshMs+'ms), 프레임 최고 '+t.maxSliceMs+'ms';
  }
  controls.update();
  if(renderDirtyFrames>0){
    renderer.render(scene,camera);
    renderDirtyFrames--;
    frameCounter++;
    shaderIdleFrames=0;
  }else if(!hasAnimation&&!elastic.isActive()){
    // One supported GPU material at a time, only after genuine idle time.
    // Do not steal the normal view's responsive rotation budget.
    if(++shaderIdleFrames>24&&shaderIdleFrames%8===0)
      elastic.advanceShaderWarmup(renderer,camera,scene);
  }
  // Count actual WebGL renders, not the cheap RAF scheduler. Static scenes
  // should show an idle label rather than misreport a 0-FPS performance issue.
  const now=performance.now();
  if(now-fpsSampleStart>=1000){
    const fps=Math.round(frameCounter*1000/(now-fpsSampleStart));
    $('viewFps').textContent=frameCounter?
      '현재 화면 속도: '+fps+' FPS':'현재 화면 속도: 대기 (화면 변경 시 렌더링)';
    frameCounter=0;
    fpsSampleStart=now;
    const warm=elastic.shaderWarmup;
    const state=warm?
      'GPU 잡기 셰이더 준비 '+elastic.shaderWarmupCompleted+'/'+warm.queue.length+
      (elastic.shaderWarmupFailures?' (실패 '+elastic.shaderWarmupFailures+')':''):
      elastic.shaderWarmupSupported===false?'GPU 사전 준비: 병렬 컴파일 미지원':'';
    if(lastShaderWarmupStatus!==state){
      lastShaderWarmupStatus=state;
      $('shaderWarmupStatus').textContent=state;
    }
  }
}
function onResize(){
  const w=innerWidth,h=innerHeight;
  camera.aspect=w/Math.max(1,h);camera.updateProjectionMatrix();
  renderer.setSize(w,h);
  invalidateView(6);
}
window.addEventListener('resize',onResize);
updateLight();
ground.visible=$('shadows').checked;
refreshPov();
draw();
Native.ready();
await refreshLibrary(true);
toast('GLB · FBX · OBJ | 조명 설정 자동 저장 · 우측 하단 휠',3200);
