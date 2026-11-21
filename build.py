import pathlib
root = pathlib.Path(__file__).parent
css = (root/'src/shell.css').read_text() + (root/'src/components.css').read_text()
core = (root/'src/core.js').read_text()
ui = (root/'src/ui.js').read_text()
html = f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Design Bazaar</title>
<meta name="description" content="Design Bazaar — create, validate and export design systems as Markdown and design tokens for React, Angular and any modern UI stack.">
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect x='2' y='9' width='28' height='21' rx='5' fill='%23f97316'/%3E%3Ccircle cx='16' cy='21' r='4' fill='%231f1b3a'/%3E%3C/svg%3E">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=IBM+Plex+Sans:wght@300;400;600&display=swap">
<script>(function(){{var t='dark';try{{t=localStorage.getItem('designbazaar.theme')||'dark';}}catch(e){{}}document.documentElement.setAttribute('data-app-theme',t==='light'?'light':'dark');}})();</script>
<style>
{css}
</style>
<style id="ds-vars"></style>
</head>
<body>
<svg width="0" height="0" style="position:absolute" aria-hidden="true" focusable="false">
  <filter id="cvd-protanopia"><feColorMatrix type="matrix" values="0.567 0.433 0 0 0  0.558 0.442 0 0 0  0 0.242 0.758 0 0  0 0 0 1 0"/></filter>
  <filter id="cvd-deuteranopia"><feColorMatrix type="matrix" values="0.625 0.375 0 0 0  0.7 0.3 0 0 0  0 0.3 0.7 0 0  0 0 0 1 0"/></filter>
  <filter id="cvd-tritanopia"><feColorMatrix type="matrix" values="0.95 0.05 0 0 0  0 0.433 0.567 0 0  0 0.475 0.525 0 0  0 0 0 1 0"/></filter>
</svg>
<div id="app"><noscript>Design Bazaar needs JavaScript.</noscript></div>
<div id="toasts" aria-live="polite"></div>
<script>
{core}
</script>
<script>
{ui}
</script>
</body>
</html>
"""
(root/'index.html').write_text(html)
print('built', len(html)//1024, 'KB')
