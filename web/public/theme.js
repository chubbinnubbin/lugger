// Runs before first paint: apply the saved mode, look and accent so the page never flashes.
(function () {
  try {
    var ls = localStorage;
    // One-time move of settings saved under the app's first name (Ferry).
    for (var i = ls.length - 1; i >= 0; i--) {
      var k = ls.key(i);
      if (k && k.indexOf('ferry.') === 0) {
        var nk = 'lugger.' + k.slice(6);
        if (ls.getItem(nk) === null) ls.setItem(nk, ls.getItem(k));
        ls.removeItem(k);
      }
    }
    var d = document.documentElement;
    d.setAttribute('data-theme', ls.getItem('lugger.theme') || 'system');
    var s = ls.getItem('lugger.skin');
    if (s && s !== 'sightline') d.setAttribute('data-skin', s);
    var p = ls.getItem('lugger.palette');
    if (p && p !== 'blue') d.setAttribute('data-palette', p);
  } catch (e) { /* storage blocked: defaults apply */ }
})();
