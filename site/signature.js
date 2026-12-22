// Draws the scene (scene.js) in this page's own style.
(function () {
  "use strict";
  var line = document.getElementById("sentence");
  var spoken = document.getElementById("spoken");
  var skip = document.getElementById("skip");
  document.getElementById("hint").hidden = false;
  skip.addEventListener("click", scene.skip);
  document.querySelectorAll("#machines li").forEach(function (li) {
    var name = li.dataset.machine, b = document.createElement("button");
    b.type = "button";
    b.append.apply(b, Array.from(li.childNodes));
    li.append(b);
    b.addEventListener("click", function () { scene.press(name); });
  });
  function draw() {
    var s = scene.sentence();
    line.textContent = s.text;
    line.className = "sentence " + s.level;
    document.querySelectorAll("#machines li").forEach(function (li) {
      li.querySelector(".state").textContent = scene.state(li.dataset.machine);
    });
  }
  // A screen reader hears the sentence after a press and once time stops, not every fast minute.
  scene.on(function (what) {
    draw();
    skip.hidden = !scene.running();
    if (what === "press" || !scene.running()) spoken.textContent = scene.sentence().text;
  });
  draw();
})();
