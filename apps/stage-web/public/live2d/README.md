# Asryna Live2D resources

The default model is `mao/mao_pro.model3.json`. The legacy `aisling/` directory holds Hiyori for older configurations. Keep relative paths intact.

Review [Cubism Core distribution](https://docs.live2d.com/en/cubism-sdk-manual/cubism-core/) and the [sample model terms](https://www.live2d.com/eula/live2d-sample-model-terms_en.html) before sharing source or builds. The renderer build copies this public directory. Obtain Core from the official Cubism SDK for Web.

Place the files here without renaming paths referenced by `model3.json`:

```text
public/live2d/
├── live2dcubismcore.min.js       # From the official Cubism SDK for Web
├── mao/mao_pro.model3.json
└── aisling/
    ├── aisling.model3.json
    ├── *.moc3
    ├── textures/
    └── optional motions, physics, expressions, and pose files
```

Use `VITE_CUBISM_CORE_URL` and `VITE_LIVE2D_MODEL_URL` to point at different
same-origin paths.
