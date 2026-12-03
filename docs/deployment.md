# Mediaserver 管理員部署說明

## 安裝

在 Ubuntu 主機先準備 Git 和 Node.js。可以使用 [nvm](https://github.com/nvm-sh/nvm) 安裝 Node.js。

以一般使用者執行安裝腳本。腳本會在需要時要求 sudo，並安裝依賴、建置 MediaServer、透過 PM2 啟動服務。

```bash
git clone https://github.com/yangtandev/mediaserver.git
cd mediaserver
bash ./install.sh
```

安裝後，在伺服器本機開啟 `http://localhost:9080/cctv/`。遠端使用者請透過下方的 HTTPS 設定存取。

## 啟用縮時收集

在專案目錄執行以下指令。若截圖服務已在執行，可略過第一行。

```bash
pm2 start rtsp-to-image.js --time
pm2 start collect-images.js --time
pm2 save
```

確認攝影機已加入 **Config → Timelapse** 並儲存，等收集到截圖後即可[生成與播放縮時](../README.md#time-lapse-縮時攝影)。縮時收集器使用 `7000` 埠。

## 啟用 Frame Animation

先啟動截圖服務，再啟動 WebSocket。若截圖服務已在執行，可略過第一行。

```bash
pm2 start rtsp-to-image.js --time
pm2 start websocket-server.js --time
pm2 save
```

Frame Animation 的 WebSocket 使用 `4000` 埠。

## HTTPS 與反向代理

Node API 與 ZLMediaKit 網頁服務監聽本機位址。遠端存取請由 Nginx HTTPS 提供，並將網站和 `/api/` 限制給有權限的使用者。若尚未配置 HTTPS 憑證，可參照 [Certbot 安裝說明](https://certbot.eff.org/instructions)。

在 Nginx 的 `http` 區塊加入以下對應。它讓同一路徑可以同時提供網頁和 WebSocket 串流。[Nginx WebSocket 反向代理說明](https://nginx.org/en/docs/http/websocket.html)

```nginx
map $http_upgrade $mediaserver_connection_upgrade {
    default upgrade;
    '' close;
}
```

在站點原有的 HTTPS `server` 區塊加入：

```nginx
location /mediaserver/ {
    proxy_pass http://127.0.0.1:9080/;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $mediaserver_connection_upgrade;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
}

# ZLMediaKit 管理 API 僅供本機管理。
location ~* ^/mediaserver/index(?:/|$) {
    return 403;
}

location /api/ {
    proxy_pass http://127.0.0.1:3000/;
}

# 啟用 Frame Animation 時加入。
location /ws {
    proxy_pass http://127.0.0.1:4000;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $mediaserver_connection_upgrade;
}
```

檢查設定後重新載入 Nginx。

```bash
sudo nginx -t && sudo systemctl reload nginx
```

將 HTTPS 入口 `/mediaserver/cctv/` 和 `/mediaserver/config/` 提供給使用者。

## 部署後檢查

檢查以下執行設定檔：`ZLMediaKit/release/linux/Debug/config.ini`。

- `[http]` 的 `rootPath` 設為 `./www`。
- `[api]` 使用獨立的隨機 `secret`，設定 `apiDebug=0`。
- `[ffmpeg]` 的 `bin` 請指向本機可用的 FFmpeg，例如安裝腳本提供的 `/usr/local/bin/ffmpeg`。截圖指令使用 `snap=%s -i %s -y -f mjpeg -t 0.001 %s`。

更新部署時，先備份現有的 `config.ini` 和 `www/config/config.json`，以便保留站點及攝影機設定。
