# 地震信息预览 — DataViewer

实时聚合多源地震数据，在 **3D 地球仪** 与 **2D 地图** 上可视化展示，支持从近 1 小时到近 30 年的多时间尺度浏览与回放。

## 功能预览

![功能预览](public/preview.jpg)

---

## 核心能力

### 多源数据聚合

- **CENC**（中国地震台网中心）— 实时目录数据
- **HKO**（香港天文台）— 近 30 天地震 XML
- **USGS 历史数据** — 按年份加载，覆盖 1996–2026（长周期自动启用）
- **本地导入** — 支持合并自定义 JSON 事件（`.cache/local-import-events.json`）

跨数据源在时间窗、空间距离和震级差约束下进行 **智能去重与合并**，避免同一事件重复显示。

### 可视化

| 模式 | 说明 |
|------|------|
| **3D 地球仪** | Globe.gl 渲染，支持柱状图 / 点标记、日夜切换、自转动画 |
| **2D 地图** | Leaflet 瓦片地图，多底图（含高德等国内图源） |
| **震级图例** | 低 / 中 / 高震级以颜色和尺寸区分；近 6 小时事件带辐射动画 |
| **时间轴播放** | 在任意时间范围内按时序回放地震发生过程，支持倍速调节 |

### 时间范围

`1h` · `24h` · `7d` · `30d` · `365d` · `3y` · `5y` · `10y` · `30y` · **自定义起止时间**

长周期（≥5 年）时自动叠加 USGS 年度历史数据。

### 筛选与交互

- 按震级范围筛选（最小 / 最大震级）
- 手动刷新 + 60 秒自动刷新
- 地震列表面板（点击定位到地图 / 地球仪）
- 单条事件信息增强链接（Google、百度等搜索直达）
- 底图一键切换

### 离线与缓存

- **服务端缓存**：磁盘 + 内存双层，60s TTL，失败时用缓存兜底
- **部署冷启动备份**：自动同步缓存快照到 `public/bootstrap-cache/`
- **浏览器 IndexedDB**：客户端持久化事件数据与同步元信息
- **Service Worker**：静态资源 network-first 策略 + 地图瓦片离线缓存

---

## 快速开始

### 环境要求

- **Node.js ≥ 18**（使用内置 `fetch`，无需任何 npm 依赖）

### 启动

```bash
node server.js
```

或使用 npm：

```bash
npm start
```

Windows 用户可双击 `start.bat`。

### 访问

```
http://localhost:3000
```

---

## API

### `GET /api/earthquakes`

| 参数 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `period` | string | `24h` | 时间范围：`1h` `24h` `7d` `30d` `365d` `3y` `5y` `10y` `30y` `custom` |
| `limit` | number | `200` | 返回条数上限（1–200） |
| `refresh` | `0` \| `1` | `0` | 为 `1` 时强制刷新，忽略缓存 |
| `slim` | `0` \| `1` | `0` | 精简字段，减少载荷体积 |
| `compact` | `0` \| `1` | `0` | 紧凑格式 |
| `minmag` | number | — | 最小震级筛选 |
| `since` | ISO 时间 | — | 增量拉取：仅返回该时间之后的事件 |
| `include_updated` | `0` \| `1` | `0` | 包含已更新的事件 |

### `GET /api/health`

服务健康检查。

### `GET /api/cache/bootstrap`

获取缓存快照（用于冷启动恢复）。

---

## 项目结构

```
DataViewer/
├── server.js                  # Node HTTP 服务 & 数据聚合逻辑
├── package.json
├── start.bat                  # Windows 一键启动
├── public/
│   ├── index.html             # 主页面
│   ├── app.js                 # 前端：地图/地球仪/播放/IndexedDB
│   ├── styles.css             # 样式
│   ├── enrichment-links.js    # 事件信息增强链接生成
│   ├── sw.js                  # Service Worker
│   └── bootstrap-cache/       # 缓存冷启动备份（运行时自动生成）
└── .cache/                    # 运行时数据（已 gitignore）
    ├── earthquake-cache.json  # 服务端主缓存
    ├── local-import-events.json  # 可选：本地导入事件
    └── historical/            # USGS 年度历史数据
```

---

## 技术栈

| 层面 | 技术 |
|------|------|
| 运行时 | Node.js（仅内置模块，零依赖） |
| 3D 可视化 | Globe.gl + Three.js |
| 2D 地图 | Leaflet |
| 浏览器存储 | IndexedDB + Service Worker |
| 压缩 | 服务端 gzip（大响应自动启用） |
