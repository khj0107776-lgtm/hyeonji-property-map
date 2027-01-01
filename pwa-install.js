/* Install controls: no changes to authentication or property storage. */
(function () {
  "use strict";
  const button = document.getElementById("hyeonjiPwaInstall");
  if (!button) return;
  let deferredPrompt = null, installedNow = false;
  const displayMode = window.matchMedia("(display-mode: standalone)");
  const isStandalone = () => installedNow || displayMode.matches || window.navigator.standalone === true;
  const render = () => { button.hidden = isStandalone(); };
  const showHelp = () => {
    const ua = navigator.userAgent || "";
    const isiOS = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    const isAndroid = /Android/i.test(ua);
    let steps;
    if (isiOS) {
      steps = "Safari에서 이 페이지를 연 후 공유 버튼 → 홈 화면에 추가 → 추가를 선택하세요.";
    } else if (isAndroid) {
      steps = "Chrome에서 오른쪽 위 ⋮ 메뉴 → 앱 설치 또는 홈 화면에 추가를 선택하세요.";
    } else {
      steps = "Chrome 또는 Edge 주소창의 앱 설치 아이콘을 누르거나, 브라우저 메뉴에서 이 페이지를 앱으로 설치하세요. 이미 설치한 경우 해당 앱 아이콘을 실행하세요.";
    }
    window.alert("현지 매물지도 앱 설치\n\n" + steps);
  };
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferredPrompt = event;
    render();
  });
  window.addEventListener("appinstalled", () => {
    deferredPrompt = null;
    installedNow = true;
    render();
  });
  if (displayMode.addEventListener) displayMode.addEventListener("change", render);
  else if (displayMode.addListener) displayMode.addListener(render);

  button.addEventListener("click", async () => {
    if (isStandalone()) return;
    if (!deferredPrompt) { showHelp(); return; }
    const prompt = deferredPrompt;
    deferredPrompt = null;
    button.disabled = true;
    try {
      await prompt.prompt();
      await prompt.userChoice;
    } catch (error) {
      console.warn("PWA installation prompt unavailable", error);
      showHelp();
    } finally {
      button.disabled = false;
      render();
    }
  });
  render();
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js", { scope: "./" }).catch((error) => {
      console.warn("PWA service worker registration failed", error);
    });
  }
})();
