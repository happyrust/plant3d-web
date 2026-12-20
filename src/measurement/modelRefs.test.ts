import {expect,it} from 'vitest';

import {measurementModelRefs} from './modelRefs';

import type { MeasurementPoint } from '@/composables/useToolStore';

it('角度包含角点，点标高保留精确实例和工程编号',()=>{
  const point:MeasurementPoint={entityId:'o:1_2:0',worldPos:[0,0,0],sourceInfo:{source:'mesh_pick_point',refno:'1_2'}};
  const base={id:'a',visible:true,createdAt:1};
  const refs=measurementModelRefs({...base,kind:'angle',origin:point,corner:{entityId:'1_3',worldPos:[0,0,0]},
    target:{entityId:'1_4',worldPos:[0,0,0]}});
  expect(new Set(refs)).toEqual(new Set(['1_2','o:1_2:0','1_3','1_4']));
  expect(measurementModelRefs({...base,kind:'elevation_point',point,absoluteElevation:1,datumElevation:0,relativeElevation:1}))
    .toEqual(['1_2','o:1_2:0']);
});
