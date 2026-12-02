const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const FFMPEG_PATH = '/usr/local/bin/ffmpeg';
const jobs = new Map();
let queue = Promise.resolve();
let pending = 0;
let activeProcess;
let stopping = false;

function timelapseCameraKey(rtsp) {
    try {
        const url = new URL(rtsp);
        if (url.protocol !== 'rtsp:' || !url.host) return null;
        return JSON.stringify([url.host.toLowerCase(), url.pathname || '/', url.search]);
    } catch {
        return null;
    }
}

function rtspAuthority(url) {
    return url.match(/^rtsp:\/\/([^/?#]+)/i)?.[1].split('@').pop() || '';
}

function timelapsePaths(rtsp, root) {
    if (!timelapseCameraKey(rtsp)) return null;

    // Keep the existing collection and MP4 names so installed systems retain their data.
    const legacyName = rtsp.split('@').pop();
    const parts = legacyName.split('/').filter(Boolean);
    const id = legacyName.match(/\d+/g)?.join('');
    if (!id || parts.some(part => part === '.' || part === '..' || /[\\\x00-\x1f\x7f]/.test(part))) {
        return null;
    }

    const cameraPath = parts.join('/');
    const videoParts = ['backup', 'video', ...parts, 'collection', `${id}.mp4`];
    return {
        cameraPath,
        imageId: rtspAuthority(rtsp).match(/\d+/g)?.join(''),
        images: path.resolve(root, 'backup', 'image', cameraPath, 'collection'),
        output: path.resolve(root, ...videoParts),
        publicPath: ['time-lapse', ...videoParts].map(encodeURIComponent).join('/'),
    };
}

function timelapseVideo(paths) {
    if (!paths) return null;
    let stat;
    try {
        stat = fs.statSync(paths.output, { throwIfNoEntry: false });
    } catch {
        // An unreadable time-lapse must not prevent CCTV from listing its recordings.
        return null;
    }
    if (!stat?.isFile() || stat.size === 0) return null;
    return {
        path: `${paths.publicPath}?t=${stat.mtimeMs}`,
        updatedAt: stat.mtime.toISOString(),
    };
}

function timelapseStatus(paths) {
    if (!paths) return { status: 'failed', error: '攝影機 RTSP 格式不支援縮時' };
    const job = jobs.get(paths.output);
    if (job) return job;
    return { status: timelapseVideo(paths) ? 'completed' : 'idle' };
}

function failureReason(err, stderr) {
    if (err.killed) return '轉檔已中止或逾時';
    if (err.code === 'ENOENT' && err.path === FFMPEG_PATH) return '找不到 FFmpeg';
    if (err.code === 'ENOSPC' || /No space left on device/i.test(stderr)) return '磁碟空間不足';
    if (err.code === 'EACCES' || err.code === 'EPERM' || /Permission denied/i.test(stderr)) return '無法讀寫縮時檔案，請檢查目錄權限';
    if (/Invalid data|error decoding|Could not find codec parameters/i.test(stderr)) return 'FFmpeg 無法讀取截圖，請檢查 JPG 是否損毀';
    return 'FFmpeg 轉檔或影片寫入失敗，請查看 mediaserver 日誌';
}

async function encode(paths, fps, job) {
    let tempDir;
    try {
        if (!Number.isFinite(fps) || fps <= 0) {
            throw new Error('framesPerSecond 須為正數');
        }
        if (!fs.existsSync(paths.images) || !fs.readdirSync(paths.images, { withFileTypes: true })
            .some(entry => entry.isFile() && entry.name.endsWith('.jpg'))) {
            throw new Error('尚未收集到截圖');
        }

        const dir = path.dirname(paths.output);
        fs.mkdirSync(dir, { recursive: true });
        tempDir = fs.mkdtempSync(path.join(dir, '.encoding-'));
        const temporary = path.join(tempDir, 'video.mp4');

        await new Promise((resolve, reject) => {
            const args = [
                '-nostdin', '-hide_banner', '-loglevel', 'error', '-xerror',
                '-framerate', String(Math.min(fps, 60)), '-pattern_type', 'glob',
                '-threads', '1', '-i', '*.jpg',
                '-filter_threads', '2', '-vf', 'scale=1920:1080:out_range=tv,setsar=1',
                '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-threads', '2',
                '-pix_fmt', 'yuv420p', '-movflags', '+faststart', temporary,
            ];
            activeProcess = execFile(FFMPEG_PATH, args, {
                cwd: paths.images,
                timeout: 60 * 60 * 1000,
                killSignal: 'SIGKILL',
            }, (err, stdout, stderr) => {
                activeProcess = null;
                if (!err) return resolve();
                console.error('[ERROR] Time-lapse FFmpeg:', stderr || err.message);
                reject(new Error(failureReason(err, stderr)));
            });
        });

        if (!fs.statSync(temporary).size) throw new Error('FFmpeg 未產生可播放的影片');
        fs.renameSync(temporary, paths.output);
        job.status = 'completed';
    } catch (err) {
        job.status = 'failed';
        job.error = err.code ? failureReason(err, '') : err.message;
        if (err.code) console.error('[ERROR] Time-lapse file operation:', err.message);
    } finally {
        if (tempDir) {
            try {
                fs.rmSync(tempDir, { recursive: true, force: true });
            } catch (err) {
                console.warn('[WARN] Could not clean time-lapse temporary files:', err.message);
            }
        }
    }
}

function startTimelapse(paths, fps) {
    if (!paths) return timelapseStatus(paths);
    if (stopping) return { status: 'failed', error: '服務正在重新啟動' };
    const existing = jobs.get(paths.output);
    if (existing?.status === 'running' || existing?.status === 'queued') return existing;

    // Use one encoder at a time to leave resources for live recording.
    const job = { status: pending ? 'queued' : 'running' };
    jobs.set(paths.output, job);
    pending += 1;
    queue = queue.then(async () => {
        job.status = 'running';
        if (!stopping) await encode(paths, Number(fps), job);
        pending -= 1;
    });
    return job;
}

function removeTimelapse(paths, expectedPath) {
    const job = jobs.get(paths.output);
    if (job?.status === 'running' || job?.status === 'queued') return 'busy';

    const video = timelapseVideo(paths);
    if (!video) return 'missing';
    if (video.path !== expectedPath) return 'changed';

    // The caller supplies a version to compare. Only the configured MP4 is removed.
    fs.unlinkSync(paths.output);
    jobs.delete(paths.output);
    return 'deleted';
}

function stopTimelapse() {
    stopping = true;
    activeProcess?.kill('SIGKILL');
}

module.exports = { rtspAuthority, timelapseCameraKey, timelapsePaths, timelapseVideo, timelapseStatus, startTimelapse, removeTimelapse, stopTimelapse };
