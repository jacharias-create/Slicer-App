import { createSlicer } from 'three-slicer'
import { deriveKernelParams, ignoredKernelSettings } from 'three-slicer/settings'
// binary STL cube 20mm centered origin, base z=0
function cubeSTL(s=20){const h=s/2;const v=[[-h,-h,0],[h,-h,0],[h,h,0],[-h,h,0],[-h,-h,s],[h,-h,s],[h,h,s],[-h,h,s]];
const f=[[0,2,1],[0,3,2],[4,5,6],[4,6,7],[0,1,5],[0,5,4],[1,2,6],[1,6,5],[2,3,7],[2,7,6],[3,0,4],[3,4,7]];
const buf=new ArrayBuffer(84+f.length*50);const dv=new DataView(buf);dv.setUint32(80,f.length,true);
f.forEach((t,i)=>{let o=84+i*50+12;t.forEach(vi=>{v[vi].forEach(c=>{dv.setFloat32(o,c,true);o+=4})});});return buf}
const settings={printable_area:[[0,0],[230,0],[230,230],[0,230]],printable_height:265,nozzle_diameter:[0.4],
layer_height:0.2,initial_layer_print_height:0.2,wall_loops:3,sparse_infill_density:15,sparse_infill_pattern:'gyroid',
nozzle_temperature:[255],nozzle_temperature_initial_layer:[255],textured_plate_temp:[80],textured_plate_temp_initial_layer:[80],curr_bed_type:'Textured PEI Plate',
enable_support:1,support_type:'tree(auto)',support_style:'tree_strong',support_top_z_distance:0.28,support_interface_top_layers:3,support_interface_spacing:0.25,
brim_width:5,brim_object_gap:0.4,seam_position:'aligned',outer_wall_speed:60,inner_wall_speed:80,sparse_infill_speed:100,initial_layer_speed:30,
fan_max_speed:50,fan_min_speed:50,retraction_length:[0.5],retraction_speed:[40],enable_pressure_advance:[1],pressure_advance:[0.05],filament_flow_ratio:[0.98],filament_diameter:[1.75],filament_density:[1.27],machine_start_gcode:'G28\nSET_PRESSURE_ADVANCE ADVANCE=0.05',machine_end_gcode:'M104 S0\nM140 S0\nM84'}
const params=deriveKernelParams(settings)
console.log('params subset',JSON.stringify({bed_width:params.bed_width,bed_depth:params.bed_depth,nozzle_temp:params.nozzle_temp,bed_temp:params.bed_temp,support_style:params.support_style,fan_speed:params.fan_speed,pressure_advance:params.pressure_advance,enable_pressure_advance:params.enable_pressure_advance,retract_length:params.retract_length,brim_width:params.brim_width}))
console.log('ignored',ignoredKernelSettings(settings))
const slicer=await createSlicer()
const t0=Date.now();const r=slicer.slice(cubeSTL(),params);const ms=Date.now()-t0
console.log('error',r.error,'warnings',r.warnings)
console.log('stats',JSON.stringify(r.stats))
console.log('ms',ms,'gcode bytes',r.gcode?.length)
console.log(r.gcode.split('\n').slice(0,25).join('\n'))
console.log('has M109 S255',/M109 S255/.test(r.gcode),'M190 S80',/M190 S80/.test(r.gcode),'PA',/PRESSURE_ADVANCE|M900/.test(r.gcode))
slicer.dispose()
