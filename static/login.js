"use strict";

const hub = document.querySelector(".login-art .hub-body");
Field.start(document.getElementById("field"));
Field.waveFrom(hub);
setInterval(() => Field.waveFrom(hub), 4200);

// Checking a password takes a moment on a Raspberry Pi Zero: show that it is working.
const submit = document.querySelector(".login button");
document.querySelector(".login form").addEventListener("submit", () => {
  submit.textContent = "Logging in…";
  submit.classList.add("busy");
});
addEventListener("pageshow", () => {
  submit.textContent = "Log in";
  submit.classList.remove("busy");
});
