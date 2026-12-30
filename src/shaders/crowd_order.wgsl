// New march targets for chosen soldiers (crowd.order). On the GPU so that only the LIVING take them: a dead soldier's target fields carry its ragdoll's starting velocity.
struct Soldier {
  pos: vec3<f32>, heading: f32,
  speed: f32, phase: f32, state: u32, team: u32,
  blend: f32, clipA: u32, clipB: u32, scale: f32,
  tx: f32, tz: f32, speedMul: f32, hitTime: f32,
};
struct Order { index: u32, tx: f32, tz: f32, count: u32 };    // count: the number of orders (read from the first)

@group(0) @binding(0) var<storage, read_write> soldiers: array<Soldier>;
@group(0) @binding(1) var<storage, read> orders: array<Order>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= orders[0].count) { return; }
  let o = orders[gid.x];
  let st = soldiers[o.index].state;
  if (st == 2u || st == 3u) { return; }                         // dead, or a preview
  soldiers[o.index].tx = o.tx;
  soldiers[o.index].tz = o.tz;
  soldiers[o.index].state = 0u;
}
