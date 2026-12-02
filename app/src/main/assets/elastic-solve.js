// Pure numeric surface-graph solver. Runs in a Worker without Three.js.
// Its input contains only transferred typed arrays: world-space candidate
// node positions, actual mesh topology, and verified cross-mesh seam edges.
// No material, geometry, scene or bone object crosses the thread boundary.
export function* solveSurfaceGraphSteps(input) {
  const {positions, parts, edgeA, edgeB, edgeCost, startIds, origin, radius}=input;
  const n=parts.length;
  const weights=new Float32Array(n);
  if(!n||!startIds.length||!(radius>0))return {
    weights,controlGroups:0,cellSize:0,rawCount:0,affected:0
  };
  const neighbors=[];
  for(let i=0;i<n;i++){
    neighbors.push([]);
    if((i&255)===0)yield;
  }
  for(let i=0;i<edgeA.length;i++){
    if((i&255)===0)yield;
    const a=edgeA[i],b=edgeB[i],cost=edgeCost[i];
    if(a>=n||b>=n||a===b||!(cost>=0)||!Number.isFinite(cost))continue;
    neighbors[a].push([b,cost]);
    neighbors[b].push([a,cost]);
  }
  const px=id=>positions[id*3],py=id=>positions[id*3+1],pz=id=>positions[id*3+2];
  const distance=(ax,ay,az,bx,by,bz)=>
    Math.hypot(ax-bx,ay-by,az-bz);
  const reachable=new Uint8Array(n),queue=[];
  for(const id of startIds){
    if(id>=0&&id<n&&!reachable[id]){reachable[id]=1;queue.push(id);}
  }
  for(let at=0;at<queue.length;at++){
    if((at&255)===0)yield;
    for(const [other] of neighbors[queue[at]]){
      if(!reachable[other]){reachable[other]=1;queue.push(other);}
    }
  }
  const rawCount=queue.length;
  if(!rawCount)return {weights,controlGroups:0,cellSize:0,rawCount:0,affected:0};
  const MAX_CONTROLS=4096;
  let cellSize=0,groups=null,rawToGroup=null;
  for(let level=0;level<20;level++){
    cellSize=rawCount<=MAX_CONTROLS?0:
      radius*Math.sqrt(Math.PI/MAX_CONTROLS)*1.10*Math.pow(1.55,level);
    const parent=new Int32Array(n);parent.fill(-1);
    const rank=new Uint8Array(n);
    const bx=new Int32Array(n),by=new Int32Array(n),bz=new Int32Array(n);
    const find=id=>{
      while(parent[id]!==id){parent[id]=parent[parent[id]];id=parent[id];}
      return id;
    };
    const unite=(a,b)=>{
      let x=find(a),y=find(b);
      if(x===y)return;
      if(rank[x]<rank[y]){const t=x;x=y;y=t;}
      parent[y]=x;
      if(rank[x]===rank[y])rank[x]++;
    };
    let checked=0;
    for(const id of queue){
      if((++checked&255)===0)yield;
      parent[id]=id;
      if(cellSize){
        bx[id]=Math.round((px(id)-origin[0])/cellSize);
        by[id]=Math.round((py(id)-origin[1])/cellSize);
        bz[id]=Math.round((pz(id)-origin[2])/cellSize);
      }
    }
    if(cellSize){
      let checked=0;
      for(const id of queue){
        if((++checked&255)===0)yield;
        for(const [other,len] of neighbors[id]){
          if(other<=id||!reachable[other])continue;
          if(bx[id]!==bx[other]||by[id]!==by[other]||bz[id]!==bz[other])continue;
          if(parts[id]===parts[other]||len===0)unite(id,other);
        }
      }
    }
    const rootIds=new Map();
    groups=[];
    rawToGroup=new Int32Array(n);rawToGroup.fill(-1);
    let counted=0;
    for(const id of queue){
      if((++counted&255)===0)yield;
      const root=find(id);
      let gid=rootIds.get(root);
      if(gid===undefined){
        gid=groups.length;rootIds.set(root,gid);
        groups.push({x:0,y:0,z:0,count:0,neighbors:new Map(),distance:Infinity});
      }
      rawToGroup[id]=gid;
      const g=groups[gid];
      g.x+=px(id);g.y+=py(id);g.z+=pz(id);g.count++;
    }
    if(groups.length<=MAX_CONTROLS)break;
  }
  let groupCounted=0;
  for(const g of groups){
    g.x/=g.count;g.y/=g.count;g.z/=g.count;
    if((++groupCounted&255)===0)yield;
  }
  const groupLink=(a,b,cost)=>{
    if(a===b)return;
    const na=groups[a].neighbors,nb=groups[b].neighbors;
    if(cost<(na.get(b)??Infinity))na.set(b,cost);
    if(cost<(nb.get(a)??Infinity))nb.set(a,cost);
  };
  let linked=0;
  for(const id of queue){
    if((++linked&255)===0)yield;
    const ga=rawToGroup[id];
    for(const [other,len] of neighbors[id]){
      if(other<=id||!reachable[other])continue;
      const gb=rawToGroup[other];
      if(ga===gb)continue;
      const a=groups[ga],b=groups[gb];
      const cost=len===0?0:distance(a.x,a.y,a.z,b.x,b.y,b.z);
      groupLink(ga,gb,cost);
    }
  }
  const heap=[];
  const push=(id,dist)=>{
    let i=heap.length;heap.push({id,dist});
    while(i){const p=(i-1)>>1;if(heap[p].dist<=dist)break;heap[i]=heap[p];i=p;}
    heap[i]={id,dist};
  };
  const pop=()=>{
    const root=heap[0],last=heap.pop();
    if(heap.length){
      let i=0;
      while(true){
        const l=i*2+1,r=l+1;
        if(l>=heap.length)break;
        const child=r<heap.length&&heap[r].dist<heap[l].dist?r:l;
        if(last.dist<=heap[child].dist)break;
        heap[i]=heap[child];i=child;
      }
      heap[i]=last;
    }
    return root;
  };
  for(const rawId of startIds){
    if(!reachable[rawId])continue;
    const id=rawToGroup[rawId];
    const d=distance(px(rawId),py(rawId),pz(rawId),...origin);
    if(d<groups[id].distance){groups[id].distance=d;push(id,d);}
  }
  let heapProcessed=0;
  while(heap.length){
    if((++heapProcessed&255)===0)yield;
    const top=pop(),g=groups[top.id];
    if(top.dist>g.distance+1e-7)continue;
    if(top.dist>radius)break;
    for(const [other,len] of g.neighbors){
      const d=top.dist+len;
      if(d<radius&&d<groups[other].distance){
        groups[other].distance=d;push(other,d);
      }
    }
  }
  let affected=0,inspected=0;
  for(const id of queue){
    if((++inspected&255)===0)yield;
    const gid=rawToGroup[id],g=groups[gid];
    if(!Number.isFinite(g.distance))continue;
    const radial=distance(px(id),py(id),pz(id),...origin)-
      distance(g.x,g.y,g.z,...origin);
    const correction=cellSize?Math.max(-cellSize*1.8,Math.min(cellSize*1.8,radial)):0;
    const d=Math.max(0,g.distance+correction)/radius;
    if(d>=1)continue;
    const t=Math.max(0,Math.min(1,(d-.38)/.62));
    const smooth=t*t*t*(t*(t*6-15)+10);
    const w=1-smooth;
    if(w>.0001){weights[id]=w;affected++;}
  }
  return {weights,controlGroups:groups.length,cellSize,rawCount,affected};
}

// Worker use: finish synchronously because it has a dedicated thread.
// Main-thread fallback: yield* solveSurfaceGraphSteps() under the caller's
// frame budget, instead of freezing the UI when module workers are unavailable.
export function solveSurfaceGraph(input){
  const job=solveSurfaceGraphSteps(input);
  while(true){
    const step=job.next();
    if(step.done)return step.value;
  }
}
