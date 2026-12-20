import { writeFile } from 'node:fs/promises';

import { expect, test } from '@playwright/test';

import type { DimensionSystem, ExternalDimensionRecord } from '../src/dimension';
import type { DtxCompatViewer } from '../src/viewer/dtx/DtxCompatViewer';

type Demo = Window & {
  __viewerContext: { viewerRef: { value: DtxCompatViewer }; dimensionSystem: { value: DimensionSystem } };
};

test.use({ viewport:{ width:1480, height:910 }, locale:'zh-CN', video:'off' });
test('三维视口按两端可见性收放测量，保留手动隐藏和不相关读数', async ({page},info) => {
  const errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto('/?dtx_demo=primitives&dtx_demo_count=6&model_source=legacy&project_id=visibility-qa',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>{
    const context=(window as unknown as Demo).__viewerContext;
    return context?.dimensionSystem?.value && context?.viewerRef?.value?.__dtxLayer?.objectCount >= 3;
  },null,{timeout:45000});
  const keys = await page.evaluate(()=>{
    const ctx=(window as unknown as Demo).__viewerContext;
    const viewer=ctx.viewerRef.value;
    const system=ctx.dimensionSystem.value;
    const ids=viewer.__dtxLayer.getVisibleObjectIds().slice(0,3);
    const [a,b,c]=ids as [string,string,string];
    const record=(id:string,refs:string[],y:number):ExternalDimensionRecord=>({
      id,source:'measurement',role:'external',modelRefs:refs,sourceLabel:id,
      layout:{id,role:'external',kind:'linear',a:[-0.5,y,0],b:[0.5,y,0],
        labelPinned:false,authoritativeText:id,placement:{offsetM:0.12,side:1,labelT:0.5}},
    });
    system.replaceExternalSource('measurement',[
      record('AB',[a,b],0.15),record('AC',[a,c],-0.15),record('manual',[a,b],0.45),record('free',[],-0.45),
    ]);
    system.externalRegistry.setHidden('manual',true);
    system.viewport.setSelection('AB');
    viewer.requestRender?.();
    return ids;
  });
  expect(keys).toHaveLength(3);
  const snapshot=()=>page.evaluate(()=>{
    const system=(window as unknown as Demo).__viewerContext.dimensionSystem.value;
    const registry=system.externalRegistry;
    const ids=new Set(['AB','AC','manual','free']);
    return {
      records:registry.snapshot.records.filter(r=>ids.has(r.id)).length,
      visible:registry.snapshot.visibleRecords.map(r=>r.id).filter(id=>ids.has(id)).sort(),
      drawn:system.viewport.getLayouts().map(r=>r.dimensionId).filter(id=>ids.has(id)).sort(),
      hidden:[...registry.snapshot.hiddenIds].filter(id=>ids.has(id)),
      selection:system.viewport.getSelection(),
    };
  });
  const toggle=async(index:number,show:boolean)=>{
    await page.evaluate(({index,show,keys})=>{
      const viewer=(window as unknown as Demo).__viewerContext.viewerRef.value;
      if(index<0)viewer.__dtxLayer.setAllVisible(show);
      else viewer.scene.setObjectsVisible([keys[index]!],show);
      viewer.requestRender?.();
    },{index,show,keys});
  };
  const expectDrawn=async(ids:string[])=>{
    await expect.poll(snapshot,{timeout:15000}).toMatchObject({records:4,visible:ids,drawn:ids,hidden:['manual']});
    return snapshot();
  };
  const before=await expectDrawn(['AB','AC','free']);
  await toggle(1,false);
  const hidden=await expectDrawn(['AC','free']);
  expect(hidden.selection).not.toBe('AB');
  await toggle(0,false);
  await toggle(1,true);
  const stillHidden=await expectDrawn(['free']);
  await toggle(-1,false);
  await expectDrawn(['free']);
  await toggle(-1,true);
  const restored=await expectDrawn(['AB','AC','free']);
  await writeFile(info.outputPath('visibility.json'),JSON.stringify({keys,before,hidden,stillHidden,restored},null,2));
  expect(errors).toEqual([]);
});
