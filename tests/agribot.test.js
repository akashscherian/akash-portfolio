import test from "node:test";
import assert from "node:assert/strict";
import {
  CONDITIONS, COMMANDS, NUDGE_MOVE, NUDGE_TURN, PLANT_RADIUS, PUMP_SECONDS, ROBOT_RADIUS,
  checkSoil, createField, hold, isDone, nearestUnfinished, nudge, photograph, plantInReach,
  progress, pump, random, release, step, stop, whereIs,
} from "../js/logic/agribot.js";

const LAYOUTS = ["wide", "tall"];
const GAP = ROBOT_RADIUS + PLANT_RADIUS;
const near = (a, b, message) => assert.ok(Math.abs(a - b) < 1e-6, `${message ?? ""} ${a} is not ${b}`);

/* Put the robot right in front of a plant, facing it from the left */
function faceTo(state, plant) {
  Object.assign(state.robot, { x: plant.x - GAP - 0.1, y: plant.y, heading: 0 });
}
const press = (state, command) => {
  nudge(state, command);
  return step(state, 1);
};

test("the same seed gives the same field, another seed gives another mix", () => {
  assert.deepEqual(createField(7), createField(7));
  const mixes = new Set(Array.from({ length: 40 }, (_, seed) => createField(seed).plants.map((p) => p.condition + p.soil).join()));
  assert.ok(mixes.size > 30);
});

test("every field has six plants, all three conditions, and both wet and dry soil", () => {
  for (const layout of LAYOUTS) {
    for (let seed = 0; seed < 500; seed++) {
      const { plants } = createField(seed, layout);
      assert.equal(plants.length, 6);
      assert.deepEqual([...new Set(plants.map((p) => p.condition))].sort(), CONDITIONS);
      const dry = plants.filter((p) => p.soil === "Dry").length;
      assert.ok(dry >= 2 && dry <= 4, `seed ${seed} has ${dry} dry plants`);
    }
  }
});

test("the robot starts free of plants, with nothing in reach, and does not move on its own", () => {
  for (const layout of LAYOUTS) {
    for (let seed = 0; seed < 500; seed++) {
      const state = createField(seed, layout);
      for (const p of state.plants) assert.ok(Math.hypot(p.x - state.robot.x, p.y - state.robot.y) > GAP);
      assert.equal(plantInReach(state), null);
      const before = structuredClone(state);
      for (let i = 0; i < 20; i++) step(state, 0.5);
      assert.deepEqual(state, before);
    }
  }
});

test("a short press moves one exact nudge at any frame rate", () => {
  for (const dt of [1 / 120, 1 / 60, 1 / 23, 1]) {
    const state = createField(3);
    const { x, heading } = state.robot;
    hold(state, "forward");
    step(state, Math.min(dt, 0.01));
    release(state);
    while (state.motion) step(state, dt);
    near(state.robot.x - x, NUDGE_MOVE, "forward");
    nudge(state, "left");
    while (state.motion) step(state, dt);
    near(state.robot.heading - heading, -NUDGE_TURN, "left");
  }
});

test("holding keeps driving, stop ends it at once", () => {
  const state = createField(3);
  hold(state, "forward");
  step(state, 0.6);
  assert.ok(state.robot.x > createField(3).robot.x + NUDGE_MOVE);
  stop(state);
  const { x } = state.robot;
  step(state, 1);
  assert.equal(state.robot.x, x);
});

test("turning left spins the wheels against each other, driving spins them together", () => {
  const state = createField(3);
  press(state, "left");
  assert.ok(state.robot.leftWheels < 0 && state.robot.rightWheels > 0);
  near(state.robot.leftWheels, -state.robot.rightWheels);
  press(state, "right");
  near(state.robot.leftWheels, 0);
  press(state, "forward");
  near(state.robot.leftWheels, state.robot.rightWheels);
});

test("it never leaves the field or drives over a plant", () => {
  for (const layout of LAYOUTS) {
    const rnd = random(99);
    const state = createField(12, layout);
    const bumps = new Set();
    for (let i = 0; i < 6000; i++) {
      if (i % 5 === 0) hold(state, COMMANDS[Math.floor(rnd() * 1.35 * 3) % 4]);
      const { bump } = step(state, 0.1);
      if (bump) bumps.add(typeof bump);
      const { x, y } = state.robot;
      assert.ok(x >= ROBOT_RADIUS && x <= state.width - ROBOT_RADIUS && y >= ROBOT_RADIUS && y <= state.height - ROBOT_RADIUS);
      for (const p of state.plants) assert.ok(Math.hypot(p.x - x, p.y - y) > GAP - 0.02, "drove into a plant");
    }
    assert.equal(bumps.size, 2, "the random drive should meet both the edge and a plant");
  }
});

test("only a plant in front of the robot is in reach", () => {
  const state = createField(5);
  const plant = state.plants[0]; // nothing but the field edge behind the robot here
  faceTo(state, plant);
  assert.equal(plantInReach(state), plant);
  state.robot.heading = Math.PI;
  assert.equal(plantInReach(state), null);
  assert.equal(whereIs(state, plant).direction, "behind");
  state.robot.heading = Math.PI / 2;
  assert.equal(whereIs(state, plant).direction, "to the left");
  state.robot.heading = -Math.PI / 4;
  assert.equal(whereIs(state, plant).direction, "ahead to the right");
});

test("buttons do nothing when no plant is in reach", () => {
  const state = createField(5);
  const before = structuredClone(state);
  assert.equal(checkSoil(state), null);
  assert.equal(photograph(state), null);
  assert.equal(pump(state), null);
  assert.deepEqual(state, before);
});

test("the pump only ever runs because of the pump button", () => {
  for (let seed = 0; seed < 50; seed++) {
    const state = createField(seed);
    const soil = state.plants.map((p) => p.soil);
    // Everything except the pump, on every plant, with time passing.
    for (const plant of state.plants) {
      faceTo(state, plant);
      assert.equal(checkSoil(state).reading, plant.soil);
      assert.equal(photograph(state).result, plant.condition);
      for (const command of COMMANDS) press(state, command);
      stop(state);
      step(state, 5);
      assert.equal(state.pump, null);
    }
    assert.equal(state.pumpStarts, 0);
    assert.deepEqual(state.plants.map((p) => p.soil), soil, "dry soil stays dry until someone presses Pump");
    assert.equal(progress(state).finished, false);
  }
});

test("the pump wets the plant in reach only, runs for a moment, and stops when told", () => {
  const state = createField(8);
  const dry = state.plants.find((p) => p.soil === "Dry");
  const others = state.plants.filter((p) => p !== dry).map((p) => p.soil);
  faceTo(state, dry);
  const first = pump(state);
  assert.equal(first.plant, dry);
  assert.equal(first.wasDry, true);
  assert.equal(dry.soil, "Wet");
  assert.deepEqual(state.plants.filter((p) => p !== dry).map((p) => p.soil), others);
  step(state, PUMP_SECONDS / 2);
  assert.ok(state.pump);
  step(state, PUMP_SECONDS);
  assert.equal(state.pump, null);

  assert.equal(pump(state).wasDry, false, "a second time is noticed");
  stop(state);
  assert.equal(state.pump, null);
  assert.equal(state.pumpStarts, 2);
});

test("a plant is done when its soil was checked, a leaf was photographed and it is not dry", () => {
  const state = createField(8);
  const dry = state.plants.find((p) => p.soil === "Dry");
  faceTo(state, dry);
  checkSoil(state);
  photograph(state);
  assert.equal(isDone(dry), false);
  pump(state);
  assert.equal(isDone(dry), true);
  assert.equal(dry.reading, "Dry", "the reading stays what the sensor said until someone checks again");
  const wet = state.plants.find((p) => p.soil === "Wet" && p !== dry);
  faceTo(state, wet);
  photograph(state);
  assert.equal(isDone(wet), false);
  checkSoil(state);
  assert.equal(isDone(wet), true);
  assert.deepEqual(progress(state), { done: 2, total: 6, finished: false, watered: 1 });
});

/* Search with the real buttons: which plants can be brought into reach by short presses alone? */
function reachable(state) {
  const seen = new Set();
  const found = new Set();
  const key = (r) => `${Math.round(r.x / 0.4)},${Math.round(r.y / 0.4)},${Math.round(r.heading / NUDGE_TURN + 12) % 12}`;
  const queue = [{ ...state.robot }];
  seen.add(key(state.robot));
  while (queue.length && found.size < state.plants.length) {
    const from = queue.shift();
    for (const command of COMMANDS) {
      Object.assign(state.robot, from);
      press(state, command);
      const k = key(state.robot);
      if (seen.has(k)) continue;
      seen.add(k);
      queue.push({ ...state.robot });
      const plant = plantInReach(state);
      if (plant) found.add(plant.id);
    }
  }
  return found.size;
}

test("every plant in every field can be reached with short button presses", () => {
  for (const layout of LAYOUTS) {
    for (let seed = 0; seed < 60; seed++) assert.equal(reachable(createField(seed, layout)), 6, `${layout} field ${seed}`);
  }
});

test("someone who only follows the spoken directions can finish every field", () => {
  for (const layout of LAYOUTS) {
    for (let seed = 0; seed < 300; seed++) {
      const state = createField(seed, layout);
      let presses = 0;
      while (!progress(state).finished) {
        assert.ok(++presses < 400, `${layout} field ${seed} is stuck`);
        const next = nearestUnfinished(state);
        const plant = plantInReach(state);
        if (plant && !isDone(plant)) {
          if (checkSoil(state).reading === "Dry") pump(state);
          photograph(state);
        } else if (next.direction === "straight ahead") {
          press(state, "forward");
        } else {
          press(state, next.direction.includes("left") ? "left" : "right");
        }
      }
      assert.equal(nearestUnfinished(state), null);
      assert.equal(state.pumpStarts, progress(state).watered);
    }
  }
});
