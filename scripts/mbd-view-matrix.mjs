/** 读取隔离目录中的真实宿主包和求解器样例，用当前查看器采集三档视距。 */
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { chromium } from 'playwright';

const { MBD_APP_URL, MBD_REPLAY_DIR, MBD_GOLDEN_DIR, MBD_RI_PACKAGE, MBD_PICTURES, MBD_GEOMETRY_DIR } = process.env;
assert(MBD_APP_URL && MBD_PICTURES && (MBD_GEOMETRY_DIR || (MBD_REPLAY_DIR && MBD_GOLDEN_DIR && MBD_RI_PACKAGE)),
  '请配置本地 Web、新截图目录，以及同版网格目录或完整的标注样本目录');
assert(['localhost','127.0.0.1','[::1]'].includes(new URL(MBD_APP_URL).hostname), '仅连接本机查看器');
const matrix = {
  em4_equi: ['24383_76416','24383_76360','24384_24873'],
  em9_equi: ['24381_156667','24381_171221','24381_148311'],
  em4_supp: ['24383_69033','24383_69936','24383_69245'],
  em9_pipe_supp: ['24381_177936','24381_179106','24381_178140'],
  em9_inst_supp: ['support-em9-rack-wall','support-em9-rack-floor','support-em9-ri'],
  civil: ['17496_106424','24381_44303','17496_118364'],
  arch: ['24381_38695','24381_38614','24381_40192'],
  em4_pipe: ['24383_76191','24383_100028','24383_76302'],
  em9_pipe: ['24381_177376','24381_145480','24381_145737'],
};
const views = { far: 1, mid: 0.62, near: 0.38 };
const cases = Object.entries(matrix).filter(([kind])=>!MBD_GEOMETRY_DIR || kind !== 'em9_inst_supp').flatMap(([kind, names])=>names.map(name=>{
  const synthetic = name.startsWith('support-');
  const path = MBD_GEOMETRY_DIR ? resolve(MBD_GEOMETRY_DIR,name,'mbd.json') : name === 'support-em9-ri' ? MBD_RI_PACKAGE :
    resolve(synthetic ? MBD_GOLDEN_DIR : MBD_REPLAY_DIR, name+'.json');
  const source = JSON.parse(readFileSync(path,'utf8'));
  const data = source.data ?? source;
  const refno = data.subject.refno;
  let geometry;
  if (MBD_GEOMETRY_DIR) {
    assert.equal(refno, name);
    const read = file=>JSON.parse(readFileSync(resolve(MBD_GEOMETRY_DIR,refno,file),'utf8'));
    const evidence=read('evidence.json'), records=read('records.json');
    assert.deepEqual(evidence.version,data.meta.source_version);
    assert.equal(evidence.subject,refno);
    assert.equal(evidence.kind,kind);
    assert(evidence.instances>0 && evidence.triangles>0, refno+' 没有实体');
    assert.equal(records.items.length,evidence.instances);
    geometry={evidence,records};
  }
  assert.equal(data.annotation_type,kind,name);
  assert.equal(data.branch_refno,refno);
  if (synthetic) data.input_refno = refno;
  else assert(data.meta.source_version?.databases?.length,refno);
  assert(data.primitives.length,refno);
  return {kind,refno,name,synthetic,data,geometry};
}));
assert.equal(new Set(cases.map(row=>row.refno)).size,MBD_GEOMETRY_DIR ? 24 : 27);
mkdirSync(MBD_PICTURES);
const browser = await chromium.launch({channel:'chrome', args:['--enable-unsafe-swiftshader','--ignore-gpu-blocklist','--disk-cache-size=1048576','--disable-gpu-shader-disk-cache']});
const rows = [];
const cameras = new Map();
try {
  for (const mode of ['3d','flat']) {
    let page;
    const errors=[];
    for (const {kind,refno,name,synthetic,data,geometry} of cases) {
      const requests=new Set();
      console.log('begin',mode,refno);
      const keys=new Set(geometry?.records.items.flatMap(row=>row.insts.map(inst=>inst.geo_hash)) ?? []);

      if(!page || geometry) {
        page=await browser.newPage({viewport:{width:1920,height:1080},deviceScaleFactor:1});

        page.on('pageerror',err=>errors.push(err.message));
        await page.route('**/api/mbd/v2/**',route=>{
          const id=new URL(route.request().url()).pathname.split('/').at(-1);
          const record=cases.find(item=>item.refno===id);
          return record ? route.fulfill({json:record.data}) : route.abort();
        });
        if(geometry) {
          page.on('console',m=>{if(m.type()==='error' && m.text().includes('[show_refno]'))errors.push(m.text());});
          await page.route('**/api/v1/**',async route=>{
            const url=new URL(route.request().url());
            const path=url.pathname;
            if(path.endsWith('/model/records')) {
              const body=route.request().postDataJSON();
              if(body.generation_root!==refno.replace('_','/')) {
                errors.push('意外的模型查询 '+JSON.stringify(body));
                return route.abort();
              }
              return route.fulfill({json:geometry.records});
            }
            if(path.includes('/meshes/')) {
              if(path.endsWith('/batch')) return route.fulfill({status:404,json:{}});
              const key=/\/([A-Za-z0-9_]+)\.mesh$/.exec(path)?.[1];
              if(!key||!keys.has(key)) {errors.push('未登记的网格');return route.abort();}
              await route.fulfill({path:resolve(MBD_GEOMETRY_DIR,'meshes',key+'.mesh'),contentType:'application/octet-stream'});
              requests.add(key);
              return;
            }
            if(path.endsWith('/health')) return route.fulfill({json:{status:'ok',capabilities:{mesh_formats:['mesh']}}});
            if(path.endsWith('/tree/roots'))return route.fulfill({json:{project:'AMS',mdb:'/ALL',nodes:[],refno:'0/0',name:'AMS',noun:'WORL'}});
            if(path.endsWith('/model/generate')||path.endsWith('/model/ensure')){errors.push('不允许触发模型写入');return route.abort();}
            return route.fulfill({json:{items:[],data:[],nodes:[],records:[]}});
          });
        }
      }
      const output=resolve(MBD_PICTURES,mode,kind,refno);
      mkdirSync(output,{recursive:true});
      if (geometry || refno===cases[0].refno) {
        const url=new URL(MBD_APP_URL);
        url.search=new URLSearchParams(geometry ? {output_project:'AvevaMarineSample',model_source:'gen-model-v1',show_refno:refno,show_refno_select:'0',show_dbnum:String(data.meta.source_version.dbnum),mbd_refno:refno,mbd_3d:mode==='flat'?'0':'1'} : {dimension_demo:'1',dtx_demo:'primitives',dtx_demo_count:'1',
          model_source:'legacy',project_id:'mbd-qa',mbd_refno:refno,mbd_3d:mode==='flat'?'0':'1'});
        await page.goto(url.href,{waitUntil:'domcontentloaded',timeout:60000});
        if (!await page.locator('canvas.viewer').count()) {
          await page.getByText('三维查看器',{exact:true}).first().click({timeout:45000});
        }
      } else {
        await page.evaluate(id=>{
          const url=new URL(location.href);
          url.searchParams.set('mbd_refno',id);
          history.pushState({},'',url);
          window.dispatchEvent(new PopStateEvent('popstate'));
        },refno);
      }
      await page.waitForFunction(id=>window.__viewerContext?.dimensionSystem?.value?.externalRegistry.snapshot.records
        .some(r=>r.source==='mbd' && r.mbdSubjectRefno===id),refno,{timeout:30000});
      if(geometry) {
        await page.waitForFunction(()=>window.__dtxLayer?.getStats()?.compiled && window.__dtxLayer.getStats().totalObjects>0
          && window.__dtxLastMultiBranLoad?.refnos?.length>0,null,{timeout:30000});
        assert.deepEqual(requests,keys,refno+' 网格请求不齐');
        const stats=await page.evaluate(()=>window.__dtxLayer.getStats());
        assert.equal(stats.totalObjects,geometry.evidence.instances,refno+' 实例数');
        assert.equal(stats.drawTriangleCount,geometry.evidence.triangles,refno+' 三角面计数');
        geometry.evidence.loaded=stats.totalObjects;
        geometry.evidence.drawTriangles=stats.drawTriangleCount;
        geometry.evidence.uniqueMeshes=requests.size;
      }
      const fit=await page.evaluate(async id=>{
        const context=window.__viewerContext;
        const system=context.dimensionSystem.value, viewer=context.viewerRef.value.__dtxViewer;
        const pipe = system.externalRegistry.snapshot.records.some(r=>r.mbdSubjectRefno===id && r.pipeInfo);
        if (!(pipe && system.focusVisiblePipes()) && !system.focusMbdSubject(id)) throw Error('无法定位 '+id);
        await new Promise(done=>setTimeout(done,750));
        // 管道总览在视距过大时会自动关闭，逐步靠近到可以读取的最远档。
        if (pipe) {
          for(let step=0;step<6;step++){
            const ids = new Set(system.externalRegistry.snapshot.visibleRecords.map(record=>record.id));
            if(system.viewport.getLayouts().some(r=>ids.has(r.dimensionId) && !r.derived.lodHidden
                && r.derived.formattedLabel && r.primitives.length)) break;
            viewer.camera.position.lerp(viewer.controls.target,0.22);
            viewer.controls.update();
            viewer.requestRender?.();
            await new Promise(done=>setTimeout(done,600));
          }
        }
        return {at:viewer.camera.position.toArray(),target:viewer.controls.target.toArray()};
      },refno);
      if (!cameras.has(refno)) cameras.set(refno,fit);
      for (const [tier,scale] of Object.entries(views)) {
        const measure=await page.evaluate(async ({home,scale,refno})=>{
          const ctx=window.__viewerContext, v=ctx.viewerRef.value.__dtxViewer,s=ctx.dimensionSystem.value;
          v.camera.position.fromArray(home.at.map((x,i)=>home.target[i]+scale*(x-home.target[i])));
          v.controls.target.fromArray(home.target);
          const old=v.controls.enableDamping;
          v.controls.enableDamping=false; v.controls.update(); v.controls.enableDamping=old;
          v.camera.updateMatrixWorld();
          s.notifyViewerChanged?.(); v.requestRender?.();
          await new Promise(done=>setTimeout(done,600));
          const snapshot=s.externalRegistry.snapshot;
          const records=snapshot.records.filter(r=>r.source==='mbd');
          if(records.some(r=>r.mbdSubjectRefno!==refno)) throw Error('残留其他对象');
          const ids=new Set(records.map(r=>r.id));
          const svg=new DOMParser().parseFromString(s.exportSvg(),'image/svg+xml');
          const exported=new Set([...svg.querySelectorAll('[data-dimension-id]')].map(el=>el.getAttribute('data-dimension-id')));
          const rect=document.querySelector('canvas.viewer').getBoundingClientRect();
          const W=rect.width,H=rect.height;
          const layouts=s.viewport.getLayouts().filter(r=>ids.has(r.dimensionId));
          const active=layouts.filter(r=>!r.derived.lodHidden && r.primitives.length);
          const visible=active.filter(r=>r.primitives.some(p=>{
            const b=p.bounds ?? r.labelBounds;
            return b && b.x<W && b.y<H && b.x+b.width>0 && b.y+b.height>0;
          }));
          const labels=active.filter(r=>{const b=r.labelBounds;return r.derived.formattedLabel.trim()&&b.width>0
            &&b.x<W&&b.y<H&&b.x+b.width>0&&b.y+b.height>0;});
          let overlaps=0;
          for (const [i,a] of labels.entries()) for(const b of labels.slice(i+1)) {
            const x=a.labelBounds,y=b.labelBounds;
            if(Math.min(W,x.x+x.width,y.x+y.width)-Math.max(0,x.x,y.x)>1
              && Math.min(H,x.y+x.height,y.y+y.height)-Math.max(0,x.y,y.y)>1) overlaps++;
          }
          return {camera:v.camera.position.toArray(),target:v.controls.target.toArray(),canvas:[W,H],
            records:records.length,layouts:layouts.length,visible:visible.length,labels:labels.length,overlaps,
            exported:active.filter(r=>exported.has(r.dimensionId)).length,
            hiddenExported:layouts.filter(r=>r.derived.lodHidden && exported.has(r.dimensionId)).length,
            userDimensions:s.document.state.records.length};
        },{home:cameras.get(refno),scale,refno});
        assert.deepEqual(errors,[]);
        assert.equal(measure.userDimensions,0);
        assert.equal(measure.hiddenExported,0);
        if (geometry && tier === 'far') {
          // 通知依次弹出。等待队列完全退出，避免后续提示遮住读数。
          for (let attempt = 0; attempt < 5; attempt++) {
            await page.locator('.v-snackbar__content:visible').first().waitFor({state:'hidden',timeout:15000});
            await page.waitForTimeout(400);
            if (!await page.locator('.v-snackbar__content:visible').count()) break;
          }
        }
        const png=await page.locator('canvas.viewer').first().screenshot();
        writeFileSync(resolve(output,tier+'.png'),png,{flag:'wx'});
        const row={kind,refno,name,synthetic,mode,tier,scale,version:data.meta.source_version??null,
          bytes:png.length,...(geometry ? {model:geometry.evidence}:{}),...measure};
        rows.push(row);
        writeFileSync(resolve(MBD_PICTURES,'matrix.json'),JSON.stringify(rows,null,2));
        console.log(mode,kind,refno,tier,measure.labels,measure.visible,measure.exported,measure.overlaps);
      }
      if(geometry) {await page.close(); page=null;}
    }
    await page?.close();
  }
} finally { await browser.close(); }
assert.equal(rows.length,6*cases.length);
for(const row of rows.filter(r=>r.mode==='flat')){
  const other=rows.find(r=>r.mode==='3d'&&r.refno===row.refno&&r.tier===row.tier);
  for (const k of ['camera','target']) assert(row[k].every((v,i)=>Math.abs(v-other[k][i])<1e-5),'相机不一致 '+row.refno);
}
const gaps=rows.filter(row=>!row.visible||!row.labels||!row.exported);
assert.deepEqual(gaps.map(row=>[row.mode,row.refno,row.tier]),[],'以下视角无可见结果或无 SVG，请核查');
