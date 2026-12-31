/* The world behind the AgriBot simulation. No DOM in here.

   It follows the real dashboard: a person presses Forward, Left, Stop, Right or
   Backward; the soil sensor only answers "Wet" or "Dry"; the pump starts when a
   person starts it and never because of a reading.

   World units: the robot is about 1.3 long. x grows to the right, y grows
   towards the viewer, heading 0 points right and "left" makes it smaller. */

export const CONDITIONS = ["Healthy", "Powdery", "Rust"];
export const COMMANDS = ["forward", "backward", "left", "right"];

export const ROBOT_RADIUS = 0.8;
export const PLANT_RADIUS = 0.45;
export const PROBE_AHEAD = 0.9; // the centre of the reach ring, in front of the robot
export const REACH = 1.35; // the radius of that ring
export const HALF_TRACK = 0.49; // from the middle of the robot to its wheels

const SPEED = 2.3; // units per second
const TURN = (Math.PI * 5) / 6; // radians per second
export const NUDGE_TURN = Math.PI / 6; // one short press turns 30 degrees
export const NUDGE_MOVE = 0.5; // and drives this far
export const PUMP_SECONDS = 1.5;

const LAYOUTS = {
  wide: { width: 13, height: 10, xs: [3.5, 7, 10.5], ys: [2.8, 7.2], jitter: 0.3, start: { x: 1.15, y: 5, heading: 0 } },
  tall: { width: 7.6, height: 10.6, xs: [2.15, 5.45], ys: [2.1, 5, 7.9], jitter: 0.15, start: { x: 1.2, y: 9.7, heading: 0 } },
};

/* Small seeded random generator (mulberry32) */
export function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(list, rnd) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

export function createField(seed, layout = "wide") {
  const plan = LAYOUTS[layout];
  const rnd = random(seed);
  // At least one of each condition, and two to four dry plants.
  const pick = () => CONDITIONS[Math.floor(rnd() * CONDITIONS.length)];
  const conditions = shuffle([...CONDITIONS, pick(), pick(), pick()], rnd);
  const dryCount = 2 + Math.floor(rnd() * 3);
  const soils = shuffle(Array.from({ length: 6 }, (_, i) => (i < dryCount ? "Dry" : "Wet")), rnd);
  const shift = () => (rnd() * 2 - 1) * plan.jitter;

  const plants = [];
  for (const y of plan.ys) {
    for (const x of plan.xs) {
      const i = plants.length;
      plants.push({
        id: i + 1,
        x: x + shift(),
        y: y + shift(),
        condition: conditions[i],
        soil: soils[i],
        reading: null, // what the sensor showed, once someone asked
        photo: null, // what the leaf page showed, once someone took a photo
        watered: false, // got water while it was dry
        seed: Math.floor(rnd() * 1e9),
      });
    }
  }
  return {
    seed,
    layout,
    width: plan.width,
    height: plan.height,
    robot: { ...plan.start, leftWheels: 0, rightWheels: 0 },
    plants,
    motion: null,
    pump: null, // { plant, left } while water runs
    pumpStarts: 0,
    touched: false,
  };
}

/* Driving. hold() runs until release(); a short press still finishes one nudge. */
const nudgeTime = (command) => (command === "left" || command === "right" ? NUDGE_TURN / TURN : NUDGE_MOVE / SPEED);

function start(state, command, until) {
  if (!COMMANDS.includes(command)) throw new Error(`Unknown command: ${command}`);
  state.touched = true;
  state.pump = null; // as on the robot: a drive command ends with everything switched off
  state.motion = { command, time: 0, until };
}
export function hold(state, command) {
  start(state, command, Infinity);
}
export function nudge(state, command) {
  start(state, command, nudgeTime(command));
}
export function release(state) {
  if (state.motion) state.motion.until = Math.min(state.motion.until, Math.max(state.motion.time, nudgeTime(state.motion.command)));
}
export function stop(state) {
  state.motion = null;
  state.pump = null;
}

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

/* Move, then push the robot out of anything it touched. It slides past on a glancing touch. */
function drive(state, distance) {
  const { robot } = state;
  const fromX = robot.x;
  const fromY = robot.y;
  let bump = null;
  let x = fromX + Math.cos(robot.heading) * distance;
  let y = fromY + Math.sin(robot.heading) * distance;
  const gap = ROBOT_RADIUS + PLANT_RADIUS;
  for (const plant of state.plants) {
    const d = Math.hypot(x - plant.x, y - plant.y);
    if (d >= gap || d === 0) continue;
    x = plant.x + ((x - plant.x) / d) * gap;
    y = plant.y + ((y - plant.y) / d) * gap;
    bump = plant.id;
  }
  const insideX = clamp(x, ROBOT_RADIUS, state.width - ROBOT_RADIUS);
  const insideY = clamp(y, ROBOT_RADIUS, state.height - ROBOT_RADIUS);
  if (insideX !== x || insideY !== y) bump ??= "edge";
  robot.x = insideX;
  robot.y = insideY;
  const moved = Math.hypot(robot.x - fromX, robot.y - fromY) * Math.sign(distance);
  robot.leftWheels += moved;
  robot.rightWheels += moved;
  return bump;
}

/* Advance the world by dt seconds. Returns { moved, bump, stopped }. */
export function step(state, dt) {
  const result = { moved: false, bump: null, stopped: false };
  if (state.pump) {
    state.pump.left -= dt;
    if (state.pump.left <= 0) state.pump = null;
  }
  const { motion, robot } = state;
  if (!motion) return result;

  const time = Math.min(dt, motion.until - motion.time);
  motion.time += time;
  if (motion.command === "left" || motion.command === "right") {
    const angle = TURN * time * (motion.command === "left" ? -1 : 1);
    robot.heading = Math.atan2(Math.sin(robot.heading + angle), Math.cos(robot.heading + angle));
    robot.leftWheels += angle * HALF_TRACK;
    robot.rightWheels -= angle * HALF_TRACK;
  } else {
    const distance = SPEED * time * (motion.command === "forward" ? 1 : -1);
    const parts = Math.max(1, Math.ceil(Math.abs(distance) / 0.1));
    for (let i = 0; i < parts; i++) result.bump = drive(state, distance / parts) ?? result.bump;
  }
  result.moved = time > 0;
  if (motion.time >= motion.until - 1e-9) {
    state.motion = null;
    result.stopped = true;
  }
  return result;
}

/* Reach */
export function probe(robot) {
  return { x: robot.x + Math.cos(robot.heading) * PROBE_AHEAD, y: robot.y + Math.sin(robot.heading) * PROBE_AHEAD };
}
export function plantInReach(state) {
  const p = probe(state.robot);
  let best = null;
  let bestDistance = REACH;
  for (const plant of state.plants) {
    const d = Math.hypot(plant.x - p.x, plant.y - p.y);
    if (d <= bestDistance) {
      best = plant;
      bestDistance = d;
    }
  }
  return best;
}

/* The three buttons. Each works on the plant in reach and returns null when there is none. */
export function checkSoil(state) {
  const plant = plantInReach(state);
  if (!plant) return null;
  state.touched = true;
  plant.reading = plant.soil;
  return { plant, reading: plant.reading };
}
export function photograph(state) {
  const plant = plantInReach(state);
  if (!plant) return null;
  state.touched = true;
  plant.photo = plant.condition;
  return { plant, result: plant.photo };
}
export function pump(state) {
  const plant = plantInReach(state);
  if (!plant) return null;
  state.touched = true;
  const wasDry = plant.soil === "Dry";
  plant.soil = "Wet";
  if (wasDry) plant.watered = true;
  state.motion = null;
  state.pump = { plant, left: PUMP_SECONDS };
  state.pumpStarts += 1;
  return { plant, wasDry };
}

/* Progress */
export function isDone(plant) {
  return plant.reading !== null && plant.photo !== null && plant.soil === "Wet";
}
export function progress(state) {
  const done = state.plants.filter(isDone).length;
  return { done, total: state.plants.length, finished: done === state.plants.length, watered: state.plants.filter((p) => p.watered).length };
}

/* Where a plant is, seen from the robot: a phrase and how many short presses away */
const DIRECTIONS = ["straight ahead", "ahead to the right", "to the right", "behind to the right", "behind", "behind to the left", "to the left", "ahead to the left"];
export function whereIs(state, plant) {
  const { robot } = state;
  const angle = Math.atan2(plant.y - robot.y, plant.x - robot.x) - robot.heading;
  const distance = Math.hypot(plant.x - robot.x, plant.y - robot.y);
  return {
    direction: DIRECTIONS[((Math.round(angle / (Math.PI / 4)) % 8) + 8) % 8],
    presses: Math.max(1, Math.ceil((distance - PROBE_AHEAD - REACH) / NUDGE_MOVE)),
    distance,
  };
}
export function nearestUnfinished(state) {
  let best = null;
  for (const plant of state.plants) {
    if (isDone(plant)) continue;
    const place = whereIs(state, plant);
    if (!best || place.distance < best.distance) best = { plant, ...place };
  }
  return best;
}
