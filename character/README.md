# 角色預覽（第一版）

瀏覽器入面載入 `character.glb`（Tripo / poseAtelier `hdPlaid`），用 [three.js](https://threejs.org/)（已 vendor 喺 `vendor/`）顯示，介面廣東話。

## 功能

- 軌道旋轉、縮放、重設鏡頭；手機觸控可用
- 「撕破模式」：喺大腿／小腿絲襪位置拖動，拉力方向跟拖曳
- 破口輪廓來自 [`../web/fabric.js`](../web/fabric.js) 嘅 `TearProfile`（改編自 csdjk/LcL-SilkAndShade，MIT）
- 撤銷、清除、力度同大小滑桿

## 限制

角色只有一個 mesh、一張 albedo（絲襪畫喺貼圖入面）。呢一版將破口畫入 albedo UV，唔係原版 Unity 嘅 `StockingSurface`／`StockingHemDrag`／GPU 布料。UV atlas 零散時，破口可能滲去鄰近圖塊。

## 授權

- 程式同 `fabric.js` 移植：MIT，保留 [csdjk/LcL-SilkAndShade](https://github.com/csdjk/LcL-SilkAndShade) © 2026 Li ChangLong 署名
- `character.glb`／參考圖：使用者自備素材，唔屬於上游倉庫
