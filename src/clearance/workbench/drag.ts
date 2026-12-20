import { Group, Vector3 } from 'three';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';

import type { XYZ } from '../access/envelopes';
import type { DtxCompatViewer } from '@/viewer/dtx/DtxCompatViewer';

/** 坐标轴仅绑定到本次试算的临时对象。局部坐标沿工程轴，单位为毫米。 */
export function dragPreview(viewer:DtxCompatViewer,ids:string[],delta:XYZ,update:(d:XYZ)=>void,commit:()=>void){
  const {camera,canvas,scene,controls}=viewer.__dtxViewer;
  const transform=viewer.__dtxLayer.getGlobalModelMatrix().clone();
  if(!transform.determinant() || !ids.length)throw new Error('请先选择并显示移动对象。');
  const bounds=viewer.scene.getAABB(ids);
  if(!bounds||bounds.length!==6||!Array.from(bounds).every(Number.isFinite)||[0,1,2].some(i=>bounds[i]!>bounds[i+3]!)){
    throw new Error('请先定位移动对象。');
  }
  const center=new Vector3().fromArray(bounds).lerp(new Vector3().fromArray(bounds,3),0.5).applyMatrix4(transform.clone().invert());
  const frame=new Group(),anchor=new Group();
  frame.matrixAutoUpdate=false;
  frame.matrix.copy(transform);
  frame.add(anchor);
  anchor.position.copy(center).add(new Vector3(...delta));
  frame.updateMatrixWorld(true);
  const gizmo=new TransformControls(camera,canvas);
  gizmo.setMode('translate');
  gizmo.setSpace('local');
  gizmo.setSize(0.8);
  gizmo.attach(anchor);
  scene.add(frame,gizmo);
  let prior:boolean|undefined;
  const start=()=>{prior=controls.enabled;controls.enabled=false;};
  const restore=()=>{if(prior!==undefined)controls.enabled=prior;prior=undefined;};
  const release=viewer.scene?.followMeasurementVisibility?.(ids,show=>{
    frame.visible=show;gizmo.visible=show;gizmo.enabled=show;
    if(!show)restore();
  });
  const change=()=>{update(anchor.position.clone().sub(center).toArray().map(v=>Math.round(v*1000)/1000) as XYZ);};
  const render=()=>viewer.requestRender?.();
  const finish=()=>{restore();commit();};
  gizmo.addEventListener('mouseDown',start);
  gizmo.addEventListener('mouseUp',finish);
  gizmo.addEventListener('objectChange',change);
  gizmo.addEventListener('change',render);
  render();
  return {
    move(d:XYZ){if(!gizmo.dragging)anchor.position.copy(center).add(new Vector3(...d));render();},
    dispose(){
      release?.();restore();
      gizmo.removeEventListener('mouseDown',start);
      gizmo.removeEventListener('mouseUp',finish);
      gizmo.removeEventListener('objectChange',change);
      gizmo.removeEventListener('change',render);
      gizmo.detach();gizmo.removeFromParent();gizmo.dispose();frame.removeFromParent();render();
    },
  };
}
