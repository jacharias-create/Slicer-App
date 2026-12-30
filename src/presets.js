// Printer + process presets as sparse OrcaSlicer-schema settings maps.
// Values here are the ones verified to reach the WASM kernel (see test-kernel.mjs).

const rapidPetg = {
  nozzle_temperature: [255],
  nozzle_temperature_initial_layer: [255],
  textured_plate_temp: [80],
  textured_plate_temp_initial_layer: [80],
  hot_plate_temp: [80],
  curr_bed_type: 'Textured PEI Plate',
  filament_diameter: [1.75],
  filament_density: [1.27],
  filament_flow_ratio: [0.98],
  enable_pressure_advance: [1],
  pressure_advance: [0.05],
  retraction_length: [0.5],
  retraction_speed: [40],
  fan_max_speed: [50],
  fan_min_speed: [50],
}

const process = {
  layer_height: 0.2,
  initial_layer_print_height: 0.2,
  wall_loops: 3,
  sparse_infill_density: 15,
  sparse_infill_pattern: 'gyroid',
  enable_support: 1,
  support_type: 'tree(auto)',
  // Browser kernel: tree_strong is pathological on large meshes (Disk Shooter 711k tris
  // stalled >3min at 84% = support phase, 2026-12-30). Desktop Orca profile keeps strong;
  // in-browser default tree completed headless. Normal supports are the fast fallback.
  support_style: 'default',
  support_top_z_distance: 0.28,
  support_interface_top_layers: 3,
  support_interface_spacing: 0.25,
  brim_width: 5,
  brim_object_gap: 0.4,
  seam_position: 'aligned',
  outer_wall_speed: 60,
  inner_wall_speed: 80,
  sparse_infill_speed: 100,
  initial_layer_speed: 30,
  travel_speed: 150,
  // Arc fitting: curves become G2/G3 instead of hundreds of tiny G1s —
  // roughly halves segment count and G-code size on curvy parts (verified
  // headless 2026-12-30). Klipper/Marlin both handle arcs.
  enable_arc_fitting: 1,
}

export const PRINTERS = [
  {
    id: 'neptune4',
    name: 'Elegoo Neptune 4 (230×230)',
    note: 'Rapid PETG tuned: 255/80°C, PA 0.05, fan 50%, gyroid 15%',
    settings: {
      ...rapidPetg, ...process,
      printable_area: [[0, 0], [230, 0], [230, 230], [0, 230]],
      printable_height: 265,
      nozzle_diameter: [0.4],
      gcode_flavor: 'klipper',
      machine_start_gcode: 'G28\nSET_PRESSURE_ADVANCE ADVANCE=0.05',
      machine_end_gcode: 'M104 S0\nM140 S0\nM107\nM84',
    },
  },
  {
    id: 'corexy300',
    name: 'Custom CoreXY 300 (placeholder)',
    note: '300×300 enclosed triple-Z build — edit when hardware is final',
    settings: {
      ...rapidPetg, ...process,
      printable_area: [[0, 0], [300, 0], [300, 300], [0, 300]],
      printable_height: 300,
      nozzle_diameter: [0.4],
      gcode_flavor: 'klipper',
      machine_start_gcode: 'G28\nSET_PRESSURE_ADVANCE ADVANCE=0.05',
      machine_end_gcode: 'M104 S0\nM140 S0\nM107\nM84',
    },
  },
  {
    id: 'generic256',
    name: 'Generic 256×256',
    note: 'PLA-ish defaults, edit temps for your filament',
    settings: {
      ...process,
      printable_area: [[0, 0], [256, 0], [256, 256], [0, 256]],
      printable_height: 256,
      nozzle_diameter: [0.4],
      nozzle_temperature: [220],
      nozzle_temperature_initial_layer: [220],
      textured_plate_temp: [60],
      textured_plate_temp_initial_layer: [60],
      hot_plate_temp: [60],
      curr_bed_type: 'Textured PEI Plate',
      filament_diameter: [1.75],
      filament_density: [1.24],
      filament_flow_ratio: [1.0],
      enable_pressure_advance: [0],
      pressure_advance: [0.02],
      retraction_length: [0.8],
      retraction_speed: [40],
      fan_max_speed: [100],
      fan_min_speed: [100],
      gcode_flavor: 'marlin',
    },
  },
]
