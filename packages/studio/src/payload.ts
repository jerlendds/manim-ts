// Substituted by the Studio build, loaded only by a preview.
declare const ENGINE_SOURCE: string;
declare const SANDBOX_SOURCE: string;
export const engine = ENGINE_SOURCE;
export const page = `<!doctype html>
<html>
<head>
    <meta charset="utf-8"/>
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"/>

    <style>
    html,body {
        margin:0;
        background:#10141c;
        width:100%;
        height:100%;
        overflow:hidden
    }
    canvas {
        display:block;
        width:100%;
        height:100%;
        object-fit:contain
    }
    </style>
</head>
<body>
<script>${SANDBOX_SOURCE.replace(/<\/script/gi, "<\\/script")}</script>
</body>
</html>`;
