# LcL-SilkAndShade · 丝与影

用 Unity URP 实现风格化角色渲染与实时织物交互。拖动袜口，花纹和破口会随布料一起滑动、堆叠。拉伸面料时，力度和方向会改变破口的形状。

**[在线试玩 · 刻晴的衣橱](https://csdjk.github.io/LcLGenshinImpact/viewer/)**　·　[下载录屏（25.8 秒，8.36 MB）](https://raw.githubusercontent.com/csdjk/LcL-SilkAndShade/main/Docs/Demo/demo.mp4)　·　[接入指南](Docs/Integration.md)

https://github.com/user-attachments/assets/b28c2343-26a4-40f8-928a-6ecaea6086d0

<p>
  <img src="Docs/Demo/overview.jpg" width="49%" alt="角色全身与衣橱界面">
  <img src="Docs/Demo/presets.jpg" width="49%" alt="在 17 款预设中切换到网纹材质">
  <img src="Docs/Demo/stretch.jpg" width="49%" alt="局部拉伸与不规则破口">
  <img src="Docs/Demo/fold.jpg" width="49%" alt="下拉双条纹袜口时的布料堆叠">
</p>

## 在 Unity 中预览

用 **Unity 2021.3.0f1** 打开仓库根目录，选择 **Tools → Silk and Shade → Fabric Preview**。调节力度和角度，点击 **Next** 对比不同的破口。无需角色模型或场景。

[渲染着色器](Assets/Shaders) · [织物与飘带模拟](Assets/Scripts/Stockings) · [编辑器工具](Assets/Editor)

原创代码和文档采用 [MIT 许可](LICENSE)。演示中的角色、美术和音频归各自权利人所有，仓库不含角色模型和完整场景。详见[来源与许可](THIRD_PARTY_NOTICES.md)。

## 網頁版預覽（SirBatHK 版本）

[`web/`](web/) 係將 Unity 編輯器入面嘅 Fabric Preview 移植成靜態網頁，用瀏覽器打開就得，唔使 Unity，亦冇用任何角色模型、貼圖或者第三方素材。介面用廣東話，可以調種子、力度、拉力角度同網紋對齊，亦可以喺圖上面拖動設定拉力方向。

網頁版輸出同參考圖 [Docs/Fabric-42.png](Docs/Fabric-42.png)、[Docs/Fabric-43.png](Docs/Fabric-43.png) 逐個像素完全一樣。說明見 [web/README.md](web/README.md)。

本版本改編自 [csdjk/LcL-SilkAndShade](https://github.com/csdjk/LcL-SilkAndShade)，原作者 Li ChangLong，沿用 [MIT 許可](LICENSE)；素材來源同限制見 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
