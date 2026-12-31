import { createTeacher } from "../logic/hero.js";

const teacher = createTeacher((frame, transfer) => postMessage(frame, transfer));
addEventListener("message", (event) => teacher.receive(event.data));
