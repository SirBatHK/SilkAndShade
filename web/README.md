# 網頁版布料破口預覽

呢個資料夾係 Unity 編輯器工具 **Tools → Silk and Shade → Fabric Preview** 嘅靜態網頁版。用瀏覽器打開 `index.html` 就得，唔使 Unity，亦冇用任何角色模型、貼圖或者第三方素材。

- `fabric.js`：由 [`SilkFabricPreview.cs`](../Assets/Scripts/Stockings/SilkFabricPreview.cs)、[`TearProfile.cs`](../Assets/Scripts/Stockings/TearProfile.cs)、[`StockingDamage.cs`](../Assets/Scripts/Stockings/StockingDamage.cs)（`Radial`、`U`）同 [`HosieryCollection.cs`](../Assets/Scripts/Stockings/HosieryCollection.cs)（`KnitPattern`）移植。用 `Math.fround` 做 32-bit float 運算，`Math.imul` 同 `>>> 0` 做 32-bit 整數運算，同 C# 結果一致。
- `app.js`、`index.html`、`style.css`：介面（廣東話標籤）、控制項同手機版排版。

控制項：種子（Seed）、下一個、隨機、力度、拉力角度、對齊網紋線，亦可以喺圖上面拖動嚟設定拉力方向。設定會寫入網址 `#seed=…&strength=…&angle=…&net=…`，方便分享。

對比參考圖 `Docs/Fabric-42.png` 同 `Docs/Fabric-43.png`（seed 42 / 43、力度 0.72、角度 25°），網頁版輸出逐個像素完全一樣。

## 來源與許可

改編自 [csdjk/LcL-SilkAndShade](https://github.com/csdjk/LcL-SilkAndShade)，原作者 Li ChangLong，採用 [MIT 許可](../LICENSE)。詳情見 [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)。
