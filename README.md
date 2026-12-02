## 快速啟動
- 獲取原碼並執行自動安裝檔，Mediaserver 將於安裝完成後自動啟動。  
```
git clone https://github.com/yangtandev/mediaserver.git
chmod +x $HOME/mediaserver/install.sh
$HOME/mediaserver/install.sh
```
- 需要 Frame Animation 功能，請執行以下代碼:
``` 
pm2 start $HOME/mediaserver/rtsp-to-image.js --time && pm2 start $HOME/mediaserver/websocket-server.js --time && pm2 save
```
- 縮時攝影會複製 `rtsp-to-image.js` 產生的截圖。請先確認它已啟動且有產生截圖，再啟動 `collect-images.js`。
```bash
# 若 rtsp-to-image.js 尚未啟動，先執行下方第一行，等截圖產生後再執行第二行。
pm2 start "$HOME/mediaserver/rtsp-to-image.js" --time
pm2 start "$HOME/mediaserver/collect-images.js" --time && pm2 save
```
縮時收集器 `collect-images.js` 使用 `7000` 埠，`websocket-server.js` 使用 `4000` 埠，兩者可同時啟動。
開啟攝影機設定頁的 **Timelapse** 分頁，在已儲存的攝影機區塊點「生成縮時」。該區塊會顯示進度、完成或失敗原因。
生成完成後，在 CCTV 點進同一台攝影機即可選擇「播放縮時」。每台可以同時保留一段錄製回放與一支縮時影片，重新生成只會更新縮時影片。
## 環境需求

-   Git: Latest version
-   Node.js: 14.16.1 (LTS)  or later  
    請使用 nvm 安裝 Node.js: https://github.com/nvm-sh/nvm
-   ZLMediaKit: Latest version  
    按照以下教程開始安裝編譯器、依賴庫、構建和編譯項目: https://github.com/ZLMediaKit/ZLMediaKit/wiki/%E5%BF%AB%E9%80%9F%E5%BC%80%E5%A7%8B
-   Nginx: Latest version ( For HTTPS )  
    安裝可參考: https://www.digitalocean.com/community/tutorials/how-to-install-nginx-on-ubuntu-22-04
-   Certbot: Latest version ( For HTTPS )  
    安裝及申請憑證可參考: https://certbot.eff.org/instructions?ws=nginx&os=ubuntufocal  
    完成後，請於 /etc/nginx/sites-enabled/default 中，找到 listen 443 ssl 的 server，並在裡面加入:

    ```
    location /mediaserver/ {
        proxy_pass http://127.0.0.1:9080/;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $http_x_forwarded_proto;
    }

    # 管理 API 不對外開放，避免透過本機反向代理繞過驗證。
    location ~* ^/mediaserver/index(?:/|$) {
        return 403;
    }
    
    location /api/ {
        proxy_pass http://127.0.0.1:3000/;
    }

    location /ws {
        proxy_pass http://localhost:4000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "Upgrade";
    }
    ```

    最後，使用終端機輸入以下指令，以使新配置生效:

    ```
    sudo /etc/init.d/nginx restart
    ```

### 安全設定

Node API 與 ZLMediaKit HTTP/HTTPS 僅監聽 `127.0.0.1`，網頁請透過 Nginx 的 HTTPS 網址存取。修改 ZLMediaKit 原始碼後需重新編譯 `MediaServer`，並套用上方 Nginx 管理 API 封鎖設定。

部署時檢查未納入 Git 的 `ZLMediaKit/release/linux/Debug/config.ini`：使用獨立隨機 `api.secret`、設定 `apiDebug=0`，並在 `[ffmpeg]` 設定 `bin=/usr/bin/ffmpeg` 及 `snap=%s -i %s -y -f mjpeg -t 0.001 %s`。FFmpeg 命令設定只能由本機設定檔修改，API 不允許改寫。不要沿用來源不明的 runtime config。

## 功能介紹

1. 自訂的客戶列表(config): 可按照需求加入客戶的攝影機串流資訊，支援包括 RTMP、RTSP( H264 及 HEVC )等協議。  
   http://localhost:9080/config
2. 自動影像串流備分: 按日期、客戶作分類，可依需求線上瀏覽或直接下載影像檔。  
   http://localhost:9080/your_client_name/backup
3. 即時串流影像預覽(cctv): 可觀看註冊於 config 頁中的客戶的攝影機影像串流。  
   http://localhost:9080/cctv
4. 縮時攝影(Time-lapse): 自動收集排程的影像截圖，並提供功能以將其合成為縮時影片。
   - 影像收集資料夾: http://localhost:9080/time-lapse/backup/image/
   - 縮時影片資料夾: http://localhost:9080/time-lapse/backup/video/
