from pathlib import Path
root = Path(__file__).parent
index = (root/'app/src/main/assets/index.html').read_text()
app = (root/'app/src/main/assets/app.js').read_text()
imp = '''<script type="importmap">
{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.160.1/build/three.module.js","three/addons/":"https://cdn.jsdelivr.net/npm/three@0.160.1/examples/jsm/"}}
</script>'''
index = index.replace('''<script type="importmap">
{"imports":{"three":"./vendor/three.module.js","three/addons/":"./vendor/"}}
</script>''', imp)
shim = r'''<script>
// Browser-only test adapter. Android APK instead stores persistable SAF content URIs.
(function(){
  const host='https://appassets.androidplatform.net';
  let collection=[], pending=null;
  const rawFiles=new Map(), rawFolders=new Map(), objUrls=new Map();
  let picker=document.createElement('input');picker.type='file';picker.accept='.glb,.fbx,.obj';picker.hidden=true;
  let folderPicker=document.createElement('input');folderPicker.type='file';folderPicker.webkitdirectory=true;folderPicker.multiple=true;folderPicker.hidden=true;
  document.addEventListener('DOMContentLoaded',()=>{document.body.append(picker,folderPicker)});
  function find(id){return collection.find(e=>e.id===id);}
  picker.addEventListener('change',async()=>{
    const file=picker.files[0];picker.value='';if(!file)return;
    const id=pending||('preview-'+Date.now());
    const obj=find(id)||{id};Object.assign(obj,{name:file.name,uri:'browser-preview://'+file.name,
      path:file.name,size:file.size,exists:true,openedAt:Date.now()});
    if(!find(id))collection.push(obj);
    rawFiles.set(id,file);pending=null;
    await window.nativeModelChosen?.(id);
  });
  folderPicker.addEventListener('change',async()=>{
    const id=pending;pending=null;if(!id)return;
    const files=Array.from(folderPicker.files||[]);folderPicker.value='';
    const map=new Map();
    for(const f of files){
      map.set(f.webkitRelativePath?.replace(/^[^/]+\//,'')||f.name,f);
      map.set(f.name,f);
    }
    rawFolders.set(id,map);
    const entry=find(id);if(entry){entry.folderPath='브라우저 테스트: '+files.length+'개 파일';}
    await window.nativeFolderChosen?.(id);
  });
  window.Native={
    library:()=>JSON.stringify([...collection].reverse()),
    ready:()=>{},
    pickModel:()=>{pending=null;picker.click();},
    relink:id=>{pending=id;picker.click();},
    pickFolder:id=>{pending=id;folderPicker.click();},
    forget:id=>{collection=collection.filter(e=>e.id!==id);rawFiles.delete(id);rawFolders.delete(id);window.refreshLibrary?.(false);},
    version:()=>"browser-preview",
  };
  window.__previewAsset=(id,url)=>{
    if(/^(data:|blob:)/i.test(url))return url;
    const relative=url.replace(/\\/g,'/').split('/').filter(Boolean).slice(-1)[0];
    const file=rawFolders.get(id)?.get(relative);
    if(file){
      if(!objUrls.has(file))objUrls.set(file,URL.createObjectURL(file));
      return objUrls.get(file);
    }
    return url;
  };
  const nativeFetch=window.fetch.bind(window);
  window.fetch=async(input,init)=>{
    const url=String(typeof input==='string'?input:input.url||input);
    if(url.startsWith(host+'/file/')){
      const id=decodeURIComponent(url.slice((host+'/file/').length).split(/[?#]/)[0]);
      const file=rawFiles.get(id);
      return file?new Response(file,{status:200}):new Response('파일 없음',{status:404});
    }
    if(url.startsWith(host+'/sibling/')){
      const parts=new URL(url).pathname.split('/').slice(2).map(decodeURIComponent);
      const [id,...relative]=parts;
      const file=rawFolders.get(id)?.get(relative.join('/'))||rawFolders.get(id)?.get(relative.at(-1));
      return file?new Response(file,{status:200}):new Response('보조 파일 없음',{status:404});
    }
    return nativeFetch(input,init);
  };
})();
</script>'''
index = index.replace('<script type="module" src="./app.js"></script>',shim+'\n<script type="module">\n'+app+'\n</script>')
index = index.replace('Native.ready();', 'Native.ready();')
index = index.replace('<span class="mark">LIGHTWHEEL / 3D</span>', '<span class="mark">LIGHTWHEEL / 3D · WEB DEMO</span>')
index = index.replace('저장된 문서 URI의 읽기 권한을 보존합니다. 누락된 파일은 빨간색으로 표시됩니다.', '브라우저 시험판은 현재 탭에서만 파일을 기억합니다. APK는 경로를 영구 보존하고 누락을 검사합니다.')
(root.parent / 'LightWheel3D_Online_Preview.html').write_text(index)
