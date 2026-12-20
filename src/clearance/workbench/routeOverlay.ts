import { BufferGeometry, Group, Line, LineBasicMaterial, Mesh, MeshBasicMaterial, SphereGeometry, Vector3 } from 'three';

import { motionMatrix, tracedCenter } from './rigidMotion';

import type { TranslationPath } from './translationPath';
import type { DtxCompatViewer } from '@/viewer/dtx/DtxCompatViewer';

export function routeOverlay(viewer:DtxCompatViewer, path:TranslationPath, center:Vector3, refs:readonly string[]=[]){
  const group=new Group();
  group.matrixAutoUpdate=false;
  group.matrix.copy(viewer.__dtxLayer.getGlobalModelMatrix());
  const nodes=tracedCenter(center,path.waypoints_mm,path.rotation);
  const geometry=new BufferGeometry().setFromPoints(nodes);
  const mat=new LineBasicMaterial({color:'#125582',depthTest:false,transparent:true});
  const line=new Line(geometry,mat);
  line.renderOrder=110;line.raycast=()=>undefined;group.add(line);
  const markerGeometry=new SphereGeometry(Math.min(50,Math.max(1,path.length_mm/90)),12,8);
  const base=new MeshBasicMaterial({color:'#125582',depthTest:false,transparent:true});
  const warning=new MeshBasicMaterial({color:'#b42318',depthTest:false,transparent:true});
  const marker=(pos:Vector3,highlight:boolean)=>{
    const dot=new Mesh(markerGeometry,highlight?warning:base);
    dot.position.copy(pos);dot.renderOrder=highlight?112:111;dot.raycast=()=>undefined;group.add(dot);
  };
  path.waypoints_mm.forEach((p,i)=>marker(center.clone().applyMatrix4(motionMatrix(p,path.rotation,path.rotation?.angles_deg[i-1]??0)),false));
  const limit=path.first_hit??path.minimum;
  marker(center.clone().applyMatrix4(motionMatrix(limit.delta_mm,path.rotation,limit.angle_deg??0)),true);
  const release=viewer.scene?.followMeasurementVisibility?.(refs,show=>{group.visible=show;});
  viewer.__dtxViewer.scene.add(group);viewer.requestRender?.();
  return ()=>{release?.();group.removeFromParent();geometry.dispose();markerGeometry.dispose();mat.dispose();base.dispose();warning.dispose();viewer.requestRender?.();};
}
