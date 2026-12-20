const address = document.querySelector('#address');
const addressDock = document.querySelector('#address-dock');
const homeAddress = document.querySelector('#home-address');
const toolbarAddress = document.querySelector('#toolbar-address');
const toolbarStatus = document.querySelector('#toolbar-status');
const navigation = document.querySelector('#browser-navigation');
const bookmarksBar = document.querySelector('#bookmarks-bar');
const bookmarkLinks = document.querySelector('#bookmark-links');
const homeBookmarks = document.querySelector('#home-bookmarks');
const deleteAll = document.querySelector('#delete-all');
const deleteDialog = document.querySelector('#delete-downloads');
const keepDownloads = document.querySelector('#keep-downloads');
const confirmDeleteAll = document.querySelector('#confirm-delete-all');
const downloadSpeedUpgrade = document.querySelector('#download-speed-upgrade');
const premiumIndicator = document.querySelector('#premium-indicator');
const status = document.querySelector('#status');
const panelStatus = document.querySelector('#panel-status');
const resume = document.querySelector('#resume');
const keyboardDownload = document.querySelector('#download-master-keyboard');
const reload = document.querySelector('[data-action=reload]');
const tabList = document.querySelector('#tab-items');
const svgNamespace = 'http://www.w3.org/2000/svg';
let lastURL = '';
let lastTab;
let bookmarkSignature;
let panelSignature;
let currentState;
let notice;
let currentLanguage = 'en';
let clearSiteOrigin;
let deleteDownloadId;
const downloadDrafts = new Map();
let pendingDeletion;
let deletionNoticeUntil = 0;

// Only the local toolbar reports connection changes to the download manager.
for (const event of ['offline', 'online']) {
  window.addEventListener(event, () => window.deck.action('download-network', event));
}
if (!navigator.onLine) window.deck.action('download-network', 'offline');

const translations = {
  en: {
    findInPage: 'Find in page', previousMatch: 'Previous match', nextMatch: 'Next match', closeFind: 'Close find', noMatch: 'No matches',
    clearAddress: 'Clear address', searchWith: 'Search {engine} or enter a URL',
    pageZoom: 'Page zoom', zoomIn: 'Zoom in', zoomOut: 'Zoom out', zoomReset: 'Reset zoom to 100%',
    suggestions: 'Open tabs and bookmarks', switchTab: 'Switch to tab', reopenTab: 'Reopen closed tab',
    shortcuts: 'Shortcuts', suggestedSites: 'Show suggested shortcuts on new tabs', historyNavigation: 'Back / forward',
    toolbar: 'Browser tools', toolbarPosition: 'Toolbar position', toolbarTop: 'Top', toolbarBottom: 'Bottom', appearance: 'Appearance', privacy: 'Privacy', media: 'Video',
    'private-close': 'Close the last private tab?', keepPrivate: 'Keep tab open', stopPrivate: 'Cancel downloads and close',
    privateWarning: 'Closing this tab cancels unfinished private downloads. Completed files stay on disk.',
    privateTab: 'Private tab', newPrivateTab: 'New private tab', newRegularTab: 'New regular tab',
    privateSession: 'Private tabs keep their browsing session in memory.',
    siteData: 'Website data', clearSite: 'Clear website data', clear: 'Clear', clearing: 'Clearing…',
    confirmSite: 'Clear cookies and data for {site}? This may sign you out on related subdomains.',
    'site-data-cleared': 'Website data cleared.', 'site-data-error': 'Could not clear website data.',
    theme: 'Theme', darkTheme: 'Dark', lightTheme: 'Light', returnToSteam: 'Return to Steam',
    openSteamMenu: 'Steam menu', quitBrowser: 'Quit browser',
    downloadKeyboard: 'Download Master Keyboard', installKeyboard: 'Install Master Keyboard', findingRelease: 'Preparing download…',
    'keyboard-install-error': 'Could not open the Master Keyboard installer in Decky.',
    'keyboard-download-error': 'Could not find the latest Master Keyboard release.',
    videoButton: 'Show download button on videos', downloadFromPage: 'Find videos',
    navigation: 'Navigation', back: 'Back', forward: 'Forward', reload: 'Reload',
    stop: 'Stop loading', home: 'Home', address: 'Address or search term',
    placeholder: 'Search or enter a URL', go: 'Go', language: 'Language', search: 'Search',
    fullscreen: 'Fullscreen', addressShort: 'Address', history: 'History',
    resume: 'Resume page', tabCrash: 'This tab stopped responding. Reload to reopen it.',
    pointer: 'Pointer', scroll: 'Scroll', select: 'Select',
    done: 'Done',
    tabs: 'Tabs', allTabs: 'All tabs', bookmarks: 'Bookmarks', settings: 'Settings', newTab: 'New tab',
    bookmarkBar: 'Bookmarks bar',
    closeTab: 'Close tab', saveBookmark: 'Save current page', removeBookmark: 'Remove bookmark',
    emptyBookmarks: 'Save a page to open it here.', searchEngine: 'Search engine',
    preferencesError: 'Could not save your changes.',
    'video-starting': 'Getting the video…', 'video-error': 'Could not download this video',
    'video-access': 'YouTube is asking for verification or sign-in',
    'video-setup-error': 'Could not start the YouTube downloader. Check your connection and retry.',
    'video-unavailable': 'No supported download is available for this video',
    'video-source-changed': 'The video source changed. Play the video and try Download video again.',
    downloadDriveFile: 'Download file',
    driveFile: 'Google Drive file', driveConfirmInTab: 'Open Google confirmation',
    'drive-connecting': 'Connecting to Google Drive…', 'drive-confirm': 'Confirm the download on Google Drive.',
    'drive-access': 'Check your access to this file, then retry.',
    'drive-unavailable': 'This file is unavailable. Check the Drive link.',
    'drive-quota': 'Google Drive reached its download limit. Try again later.',
    'drive-timeout': 'Google Drive took too long to respond. Retry the download.',
    'drive-network': 'Could not reach Google Drive. Check your connection and retry.',
    'drive-no-file': 'Google Drive returned no file. Check the link or sharing permissions.',
    'drive-try-again': 'Use the Download button on this page to try again.',
    videos: 'Videos on this page',
    adblockOn: 'Ad blocking is on.',
    adblockLocked: 'Ad blocking is included in Premium.',
    premium: 'Premium', premiumActive: 'Premium active', premiumTrial: 'Premium trial active',
    premiumDetails: 'Master Keyboard Premium unlocks full download speed, multiple connections when supported, and ad blocking.',
    standardDownloads: 'Standard speed · Direct downloads up to 2 MiB/s',
    fasterDownloads: 'Get faster downloads',
    unlockDownloadSpeed: 'Unlock Premium to download at full speed',
    unlockPremium: 'Unlock Premium', tryPremium: 'Start 24-hour trial',
    manageInGamingMode: 'Open Master Browser from Steam Gaming Mode with Master Keyboard installed to activate Premium here.',
    premiumRestore: 'Restore purchase', licenseKey: 'License key', activateLicense: 'Activate license',
    recoverByEmail: 'Recover by receipt email', purchaseLoading: 'Connecting to Master Keyboard…',
    masterKeyboardTip: 'Use Master Keyboard for touch typing in Steam Gaming Mode.',
    plasmaTip: 'Use Master Keyboard Plasma for touch typing in KDE Plasma Desktop Mode.',
    keyboardCompanions: 'On-screen keyboards',
    viewPlasma: 'View Plasma Keyboard',
    'premium-store-error': 'Could not reach Master Keyboard Premium. Try again from Gaming Mode.',
    'premium-invalid-key': 'Enter the license key from your Master Keyboard receipt.',
    'premium-activate-error': 'Could not activate this key. Check it or recover the purchase by receipt email.',
    on: 'On', off: 'Off', popupCount: 'Pop-ups blocked on this page: {count}',
    adRequestCount: 'Ad requests blocked on this page: {count}',
    pasteDownload: 'Paste & download',
    documentsFolder: 'Documents', desktopFolder: 'Desktop', folderPath: 'Folder path', goToFolder: 'Go',
    systemFolder: 'System picker',
    lookingForVideos: 'Looking for video files…', noVideos: 'No downloadable video found. Play the video and try again.',
    downloads: 'Downloads', activeDownloads: 'Downloads ({count} active)', 'download-folder': 'Choose folder', downloadLink: 'Download link',
    downloadURL: 'File URL', addDownload: 'Download', saveTo: 'Save to', noDownloads: 'No downloads yet.',
    selectFolder: 'Use this folder', parentFolder: 'Up one level', homeFolder: 'Home folder',
    defaultFolder: 'Downloads folder', folderUnavailable: 'This folder is unavailable.',
    pause: 'Pause', resumeDownload: 'Resume', cancel: 'Cancel', retry: 'Retry',
    removeDownload: 'Remove', removeDownloadEntry: 'Remove from downloads',
    deleteFile: 'Delete file', confirmDeleteFile: 'Permanently delete this file from disk?',
    deleteAll: 'Delete all', deleteAllTitle: 'Delete all downloads?',
    deleteOneOnDisk: 'Permanently delete 1 file from disk.',
    deleteManyOnDisk: 'Permanently delete {count} files from disk.',
    removeOneOnly: 'Remove 1 entry from history only.',
    removeManyOnly: 'Remove {count} entries from history only.',
    keepActive: 'Active and paused downloads will stay.',
    'delete-all-done': 'Finished downloads cleared.',
    'delete-all-skipped': 'Some downloads could not be deleted. They remain in the list.',
    'delete-all-history-error': 'Could not save download history. Some files may already be deleted.',
    'file-deleted': 'File deleted from disk.', 'delete-file-error': 'Could not delete the file from disk.',
    'delete-file-changed': 'This file has changed since it was downloaded. Check it in its folder.',
    'delete-history-error': 'The file was deleted, but the download history could not be updated.',
    connections: '{count} connections', showFile: 'Show in folder', progressing: 'Downloading',
    offline: 'Waiting for network…', retrying: 'Reconnecting…', paused: 'Paused', completed: 'Complete',
    connecting: 'Connecting…', saving: 'Saving…',
    cancelled: 'Cancelled', interrupted: 'Interrupted', 'folder-error': 'Could not save to this folder',
    'download-timeout': 'The download timed out. Try again.',
    'download-network': 'The download connection failed. Try again.',
    'download-access': 'The link expired or access was denied. Reopen the source page for a fresh link.',
    'download-changed': 'The file changed on the server. Start the download again.',
    loading: 'Loading…', invalid: 'Enter an HTTP(S) address or a search term.',
  },
  vi: {
    findInPage: 'Tìm trong trang', previousMatch: 'Kết quả trước', nextMatch: 'Kết quả sau', closeFind: 'Đóng tìm kiếm', noMatch: 'Không tìm thấy',
    clearAddress: 'Xóa địa chỉ', searchWith: 'Tìm trên {engine} hoặc nhập địa chỉ',
    pageZoom: 'Thu phóng trang', zoomIn: 'Phóng to', zoomOut: 'Thu nhỏ', zoomReset: 'Đặt lại mức thu phóng về 100%',
    suggestions: 'Tab đang mở và dấu trang', switchTab: 'Chuyển đến tab', reopenTab: 'Mở lại tab vừa đóng',
    shortcuts: 'Lối tắt', suggestedSites: 'Hiện lối tắt gợi ý trên tab mới', historyNavigation: 'Lùi / tiến',
    'private-close': 'Đóng tab riêng tư cuối cùng?', keepPrivate: 'Giữ tab mở', stopPrivate: 'Hủy tải và đóng',
    privateWarning: 'Đóng tab này sẽ hủy các lượt tải riêng tư chưa hoàn tất. Các tệp đã tải xong vẫn được giữ lại.',
    toolbar: 'Công cụ trình duyệt', toolbarPosition: 'Vị trí thanh công cụ', toolbarTop: 'Trên', toolbarBottom: 'Dưới', appearance: 'Giao diện', privacy: 'Riêng tư', media: 'Video',
    privateTab: 'Tab riêng tư', newPrivateTab: 'Mở tab riêng tư', newRegularTab: 'Mở tab thường',
    privateSession: 'Phiên duyệt riêng tư được giữ trong bộ nhớ.',
    siteData: 'Dữ liệu website', clearSite: 'Xóa dữ liệu website', clear: 'Xóa', clearing: 'Đang xóa…',
    confirmSite: 'Xóa cookie và dữ liệu của {site}? Bạn có thể bị đăng xuất ở các tên miền phụ liên quan.',
    'site-data-cleared': 'Đã xóa dữ liệu website.', 'site-data-error': 'Không thể xóa dữ liệu website.',
    theme: 'Chế độ màu', darkTheme: 'Tối', lightTheme: 'Sáng', returnToSteam: 'Quay lại Steam',
    openSteamMenu: 'Mở menu Steam', quitBrowser: 'Thoát trình duyệt',
    downloadKeyboard: 'Tải Master Keyboard', installKeyboard: 'Cài Master Keyboard', findingRelease: 'Đang chuẩn bị tải…',
    'keyboard-install-error': 'Không mở được trình cài Master Keyboard trong Decky.',
    'keyboard-download-error': 'Không tìm được bản phát hành Master Keyboard mới nhất.',
    videoButton: 'Hiện nút tải trên video', downloadFromPage: 'Tìm video',
    navigation: 'Điều hướng', back: 'Quay lại', forward: 'Đi tới', reload: 'Tải lại',
    stop: 'Dừng tải', home: 'Trang chủ', address: 'Địa chỉ hoặc từ khóa',
    placeholder: 'Từ khóa hoặc URL', go: 'Mở', language: 'Ngôn ngữ', search: 'Tìm kiếm',
    fullscreen: 'Toàn màn hình', addressShort: 'Địa chỉ', history: 'Lịch sử',
    resume: 'Quay lại trang', tabCrash: 'Tab này đã ngừng phản hồi. Tải lại để mở lại.',
    pointer: 'Con trỏ', scroll: 'Cuộn', select: 'Chọn',
    done: 'Xong',
    tabs: 'Tab', allTabs: 'Tất cả tab', bookmarks: 'Dấu trang', settings: 'Cài đặt', newTab: 'Tab mới',
    bookmarkBar: 'Thanh dấu trang',
    closeTab: 'Đóng tab', saveBookmark: 'Lưu trang hiện tại', removeBookmark: 'Xóa dấu trang',
    emptyBookmarks: 'Lưu một trang để mở lại tại đây.', searchEngine: 'Công cụ tìm kiếm',
    preferencesError: 'Không thể lưu thay đổi.',
    'video-starting': 'Đang nhận video…', 'video-error': 'Không tải được video này',
    'video-access': 'YouTube yêu cầu xác minh hoặc đăng nhập',
    'video-setup-error': 'Không khởi động được trình tải YouTube. Kiểm tra kết nối rồi thử lại.',
    'video-unavailable': 'Video này không có bản tải xuống được hỗ trợ',
    'video-source-changed': 'Nguồn video đã thay đổi. Hãy phát video rồi bấm Tải video lại.',
    downloadDriveFile: 'Tải tệp',
    driveFile: 'Tệp Google Drive', driveConfirmInTab: 'Mở xác nhận trên Google',
    'drive-connecting': 'Đang kết nối Google Drive…', 'drive-confirm': 'Hãy xác nhận tải tệp trên Google Drive.',
    'drive-access': 'Kiểm tra quyền truy cập tệp rồi thử lại.',
    'drive-unavailable': 'Tệp không khả dụng. Hãy kiểm tra đường dẫn Drive.',
    'drive-quota': 'Google Drive đã đạt giới hạn tải xuống. Hãy thử lại sau.',
    'drive-timeout': 'Google Drive phản hồi quá chậm. Hãy thử tải lại.',
    'drive-network': 'Không kết nối được Google Drive. Hãy kiểm tra mạng rồi thử lại.',
    'drive-no-file': 'Google Drive chưa gửi tệp. Hãy kiểm tra đường dẫn hoặc quyền chia sẻ.',
    'drive-try-again': 'Bấm nút Tải xuống trên trang này để thử lại.',
    videos: 'Video trên trang',
    adblockOn: 'Đang chặn quảng cáo.',
    adblockLocked: 'Chặn quảng cáo là tính năng Premium.',
    premium: 'Premium', premiumActive: 'Đã mở khóa Premium', premiumTrial: 'Đang dùng thử Premium',
    premiumDetails: 'Master Keyboard Premium mở tốc độ tải tối đa, tải nhiều kết nối khi máy chủ hỗ trợ và chặn quảng cáo.',
    standardDownloads: 'Tốc độ chuẩn · Tải trực tiếp tối đa 2 MiB/s',
    fasterDownloads: 'Tải nhanh hơn',
    unlockDownloadSpeed: 'Mở Premium để tải ở tốc độ tối đa',
    unlockPremium: 'Mở khóa Premium', tryPremium: 'Dùng thử 24 giờ',
    manageInGamingMode: 'Mở Master Browser từ Steam Gaming Mode và cài Master Keyboard để kích hoạt Premium tại đây.',
    premiumRestore: 'Khôi phục giao dịch', licenseKey: 'Mã bản quyền', activateLicense: 'Kích hoạt mã',
    recoverByEmail: 'Khôi phục bằng email trên biên nhận', purchaseLoading: 'Đang kết nối Master Keyboard…',
    masterKeyboardTip: 'Dùng Master Keyboard để gõ cảm ứng trong Steam Gaming Mode.',
    plasmaTip: 'Dùng Master Keyboard Plasma để gõ cảm ứng trong chế độ Desktop KDE Plasma.',
    keyboardCompanions: 'Bàn phím trên màn hình',
    viewPlasma: 'Xem Plasma Keyboard',
    'premium-store-error': 'Không kết nối được Master Keyboard Premium. Hãy thử lại trong Gaming Mode.',
    'premium-invalid-key': 'Nhập mã bản quyền trên biên nhận Master Keyboard.',
    'premium-activate-error': 'Không kích hoạt được mã. Hãy kiểm tra lại hoặc khôi phục bằng email trên biên nhận.',
    on: 'Bật', off: 'Tắt', popupCount: 'Số pop-up đã chặn trên trang: {count}',
    adRequestCount: 'Số yêu cầu tải quảng cáo đã chặn trên trang: {count}',
    pasteDownload: 'Dán và tải',
    documentsFolder: 'Tài liệu', desktopFolder: 'Màn hình nền', folderPath: 'Đường dẫn thư mục', goToFolder: 'Đi',
    systemFolder: 'Chọn bằng hệ thống',
    lookingForVideos: 'Đang tìm tệp video…', noVideos: 'Chưa thấy video tải được. Hãy bật phát video rồi thử lại.',
    downloads: 'Tải xuống', activeDownloads: 'Tải xuống ({count} đang tải)', 'download-folder': 'Chọn thư mục', downloadLink: 'Link tải',
    downloadURL: 'Địa chỉ tệp', addDownload: 'Tải xuống', saveTo: 'Lưu vào', noDownloads: 'Chưa có lượt tải.',
    selectFolder: 'Dùng thư mục này', parentFolder: 'Lên một cấp', homeFolder: 'Thư mục cá nhân',
    defaultFolder: 'Thư mục tải xuống', folderUnavailable: 'Không truy cập được thư mục này.',
    pause: 'Tạm dừng', resumeDownload: 'Tiếp tục', cancel: 'Hủy', retry: 'Thử lại',
    removeDownload: 'Xóa mục', removeDownloadEntry: 'Xóa khỏi danh sách tải',
    deleteFile: 'Xóa tệp', confirmDeleteFile: 'Xóa vĩnh viễn tệp này khỏi ổ đĩa?',
    deleteAll: 'Xóa tất cả', deleteAllTitle: 'Xóa tất cả lượt tải?',
    deleteOneOnDisk: 'Xóa vĩnh viễn 1 tệp khỏi ổ đĩa.',
    deleteManyOnDisk: 'Xóa vĩnh viễn {count} tệp khỏi ổ đĩa.',
    removeOneOnly: 'Chỉ xóa 1 mục khỏi lịch sử.',
    removeManyOnly: 'Chỉ xóa {count} mục khỏi lịch sử.',
    keepActive: 'Giữ nguyên các lượt đang tải và tạm dừng.',
    'delete-all-done': 'Đã xóa các lượt tải đã kết thúc.',
    'delete-all-skipped': 'Một số lượt tải không xóa được và vẫn còn trong danh sách.',
    'delete-all-history-error': 'Không lưu được lịch sử tải xuống. Một số tệp có thể đã bị xóa.',
    'file-deleted': 'Đã xóa tệp khỏi ổ đĩa.', 'delete-file-error': 'Không thể xóa tệp khỏi ổ đĩa.',
    'delete-file-changed': 'Tệp đã thay đổi từ lúc tải. Hãy kiểm tra trong thư mục lưu.',
    'delete-history-error': 'Đã xóa tệp nhưng không thể cập nhật lịch sử tải xuống.',
    connections: '{count} luồng', showFile: 'Mở thư mục', progressing: 'Đang tải',
    offline: 'Đang chờ kết nối mạng…', retrying: 'Đang kết nối lại…', paused: 'Đã tạm dừng', completed: 'Hoàn tất',
    connecting: 'Đang kết nối…', saving: 'Đang lưu…',
    cancelled: 'Đã hủy', interrupted: 'Gián đoạn', 'folder-error': 'Không thể lưu vào thư mục này',
    'download-timeout': 'Quá thời gian tải. Hãy thử lại.',
    'download-network': 'Không thể kết nối để tải. Hãy thử lại.',
    'download-access': 'Liên kết đã hết hạn hoặc bị từ chối. Hãy mở lại trang nguồn để lấy liên kết mới.',
    'download-changed': 'Tệp trên máy chủ đã thay đổi. Hãy tải lại từ đầu.',
    loading: 'Đang tải…', invalid: 'Hãy nhập địa chỉ HTTP(S) hoặc từ khóa tìm kiếm.',
  },
};

function icon(name) {
  const image = document.createElementNS(svgNamespace, 'svg');
  image.classList.add('icon');
  image.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(svgNamespace, 'use');
  use.setAttribute('href', '#i-' + name);
  image.append(use);
  return image;
}

// Bundled icons avoid requests to third-party favicon services on the new tab page.
const suggestedSites = [
  ['Steam', 'store.steampowered.com', 'steam'],
  ['YouTube', 'www.youtube.com', 'youtube'],
  ['Reddit', 'www.reddit.com', 'reddit'],
  ['Twitch', 'www.twitch.tv', 'twitch'],
  ['Discord', 'discord.com', 'discord'],
  ['GitHub', 'github.com', 'github'],
].map(([title, host, symbol]) => ({ title, host: host.replace(/^www\./, ''), url: 'https://' + host + '/', symbol }));
const engines = { google: 'Google', duckduckgo: 'DuckDuckGo', bing: 'Bing', coccoc: 'Cốc Cốc' };
let showBookmarks = localStorage.getItem('bookmark-bar') !== 'off';
let showSuggestions = localStorage.getItem('suggested-sites') !== 'off';

function siteHost(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
}

function siteMark(url, privateTab = false) {
  const mark = document.createElement('span');
  mark.className = 'site-mark';
  mark.setAttribute('aria-hidden', 'true');
  const host = siteHost(url);
  const known = suggestedSites.find(site => site.host === host);
  if (privateTab || !host) {
    mark.append(icon(privateTab ? 'private' : 'master-mark'));
    mark.classList.add(privateTab ? 'incognito' : 'brand');
  } else if (/^[0-9.:]+$/.test(host) || host.startsWith('[')) {
    mark.append(icon('globe'));
    mark.classList.add('local');
  } else if (known) {
    mark.dataset.site = known.symbol;
    mark.append(icon('site-' + known.symbol));
  } else {
    mark.textContent = host[0].toUpperCase();
    mark.dataset.tone = String([...host].reduce((acc, ch) => acc + ch.charCodeAt(0), 0) % 5);
  }
  return mark;
}

function textSpan(text, className) {
  const span = document.createElement('span');
  span.className = className;
  span.textContent = text;
  return span;
}

function renderBookmarkBar(bookmarks) {
  const signature = JSON.stringify([bookmarks, showSuggestions]);
  if (signature === bookmarkSignature) return;
  bookmarkSignature = signature;
  function bookmarkButton({ url, title }) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'tool-button';
    button.append(siteMark(url), textSpan(title || siteHost(url), 'site-name'));
    button.title = (title || siteHost(url)) + '\n' + url;
    button.addEventListener('click', () => window.deck.action('open', url));
    return button;
  }
  bookmarkLinks.replaceChildren(...bookmarks.map(bookmarkButton));
  const sites = bookmarks.slice(-6).reverse();
  if (showSuggestions && sites.length < 6) {
    const saved = new Set(sites.map(({ url }) => siteHost(url)));
    sites.push(...suggestedSites.filter(site => !saved.has(site.host)).slice(0, 6 - sites.length));
  }
  homeBookmarks.replaceChildren(...sites.map(bookmarkButton));
}

const clearAddress = document.getElementById('clear-address');
const submitAddress = address.form.querySelector('[type=submit]');
const savePage = document.getElementById('save-page');
const matches = document.getElementById('address-matches');
const homeMatches = document.getElementById('home-matches');
const toolbarMatches = document.getElementById('toolbar-matches');
let highlighted = -1;

function updateAddressTools(focused = document.activeElement) {
  const copy = translations[currentLanguage];
  const editing = focused === address || focused === clearAddress || focused === submitAddress;
  address.form.classList.toggle('editing', editing);
  const canSave = currentState?.visible && currentState.url && !currentState.private;
  const marked = canSave && currentState.bookmarks.some(item => item.url === currentState.url);
  savePage.hidden = !canSave || editing;
  savePage.setAttribute('aria-pressed', String(!!marked));
  savePage.title = marked ? copy.removeBookmark : copy.saveBookmark;
  savePage.setAttribute('aria-label', savePage.title);
  clearAddress.hidden = !editing || !address.value;
  address.placeholder = copy.searchWith.replace('{engine}', engines[currentState?.engine] || engines.google);
}

function closeMatches() {
  if (!matches.hidden) matches.replaceChildren();
  matches.hidden = true;
  address.setAttribute('aria-expanded', 'false');
  address.removeAttribute('aria-activedescendant');
  highlighted = -1;
}

function highlightMatch(direction) {
  const options = matches.children;
  if (!options.length) return;
  options[highlighted]?.setAttribute('aria-selected', 'false');
  highlighted = (highlighted + 1 + direction + options.length + 1) % (options.length + 1) - 1;
  const option = options[highlighted];
  if (!option) return address.removeAttribute('aria-activedescendant');
  option.setAttribute('aria-selected', 'true');
  address.setAttribute('aria-activedescendant', option.id);
  option.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function suggestAddress() {
  closeMatches();
  const query = address.value.trim().toLowerCase();
  if (!query || !currentState || document.activeElement !== address) return;
  const copy = translations[currentLanguage];
  const seen = new Set();
  function add(item, tab) {
    if (!item.url || seen.has(item.url) || matches.childElementCount >= 4) return;
    if (!(item.title + ' ' + item.url).toLowerCase().includes(query)) return;
    seen.add(item.url);
    const option = document.createElement('button');
    option.type = 'button';
    option.tabIndex = -1;
    option.id = 'match-' + matches.childElementCount;
    option.setAttribute('role', 'option');
    option.setAttribute('aria-selected', 'false');
    option.title = item.url;
    option.append(icon(tab ? 'tabs' : 'bookmark'), textSpan(item.title || item.url, 'site-name'),
      textSpan(tab ? copy.switchTab : siteHost(item.url), 'match-action'));
    option.addEventListener('click', () => {
      // A background tab may have navigated or closed since the last keystroke.
      if (tab && !currentState.tabs.some(candidate => candidate.id === item.id &&
          candidate.url === item.url && candidate.private === currentState.private)) {
        return suggestAddress();
      }
      finishAddressEdit();
      window.deck.action(tab ? 'switch-tab' : 'open', tab ? item.id : item.url);
    });
    matches.append(option);
  }
  for (const tab of currentState.tabs) {
    if (tab.id !== currentState.activeId && !!tab.private === !!currentState.private) add(tab, true);
  }
  for (const item of currentState.bookmarks) {
    if (matches.childElementCount >= 4) break;
    add(item, false);
  }
  matches.hidden = !matches.childElementCount;
  address.setAttribute('aria-expanded', String(!matches.hidden));
}

// Keep focus and the Steam keyboard on the text field through a tap on a suggestion.
for (const control of [clearAddress, matches, submitAddress]) {
  control.addEventListener('pointerdown', event => { if (event.button === 0) event.preventDefault(); });
}
clearAddress.addEventListener('click', () => {
  address.focus();
  address.value = '';
  address.dispatchEvent(new Event('input', { bubbles: true }));
});
address.addEventListener('input', (event) => {
  updateAddressTools();
  if (!event.isComposing) suggestAddress();
});
address.addEventListener('compositionend', suggestAddress);

const browserHeader = document.querySelector('body > header');
let measuredHeader = 0;
new ResizeObserver(() => {
  const height = Math.round(browserHeader.getBoundingClientRect().height);
  if (!height || height === measuredHeader) return;
  measuredHeader = height;
  document.body.style.setProperty('--header-height', height + 'px');
  window.deck.chromeLayout(height);
}).observe(browserHeader);

function updateStatus() {
  const copy = translations[currentLanguage];
  updateAddressTools();
  const resumeLabel = copy[currentState?.crashed ? 'reload' : 'resume'];
  const resumeTitle = currentState?.url && (currentState.title || siteHost(currentState.url));
  resume.textContent = resumeTitle ? resumeLabel + ' · ' + resumeTitle : resumeLabel;
  document.getElementById('controller-hints').hidden = !currentState?.steamMenu;
  document.getElementById('private-label').hidden = !currentState?.private;
  document.body.classList.toggle('is-private', !!currentState?.private);
  browserHeader.classList.toggle('page-loading', !!currentState?.visible && currentState.loading);
  const pageMessage = (currentState?.visible || currentState?.crashed) &&
    (copy[currentState.failure] || currentState.failure || copy[currentState.driveState]);
  const message = notice ? copy[notice] : pageMessage || '';
  if (status.textContent !== message) status.textContent = message;
  reload.dataset.label = currentState?.loading ? 'stop' : 'reload';
  const reloadLabel = copy[reload.dataset.label];
  reload.setAttribute('aria-label', reloadLabel);
  reload.title = reloadLabel;
  reload.querySelector('use').setAttribute('href', currentState?.loading ? '#i-close' : '#i-reload');
  const downloadCount = currentState?.downloadCount || 0;
  const count = document.querySelector('#download-count');
  count.hidden = downloadCount === 0;
  count.textContent = downloadCount;
  keyboardDownload.hidden = !currentState?.showKeyboardDownload;
  keyboardDownload.disabled = !!currentState?.keyboardDownloadPending;
  keyboardDownload.textContent = currentState?.installKeyboardInDecky ? copy.installKeyboard
    : keyboardDownload.disabled ? copy.findingRelease : copy.downloadKeyboard;
  document.querySelector('#open-downloads').setAttribute('aria-label',
    downloadCount ? copy.activeDownloads.replace('{count}', downloadCount) : copy.downloads);
  downloadSpeedUpgrade.hidden = !currentState?.standardDownloadActive ||
    currentState.panel === 'downloads' || currentState.panel === 'premium';
  bookmarksBar.hidden = !(!downloadSpeedUpgrade.hidden || showBookmarks && currentState?.visible && currentState.bookmarks.length > 0);
  bookmarkLinks.hidden = !showBookmarks || !currentState?.visible;
  premiumIndicator.hidden = !currentState?.premium;
  const premiumLabel = currentState?.premiumAccess === 'trial' ? copy.premiumTrial : copy.premiumActive;
  premiumIndicator.setAttribute('aria-label', 'PRO · ' + premiumLabel);
  premiumIndicator.title = premiumLabel;
  document.querySelector('#download-current').hidden = !currentState?.canDownloadDriveFile || !currentState.visible;
}

function setLanguage(locale) {
  currentLanguage = Object.hasOwn(translations, locale) ? locale : 'en';
  const copy = translations[currentLanguage];
  document.documentElement.lang = currentLanguage;
  window.deck.action('ui-language', currentLanguage);
  for (const element of document.querySelectorAll('[data-text]')) {
    element.textContent = copy[element.dataset.text];
  }
  for (const element of document.querySelectorAll('[data-label]')) {
    const label = copy[element.dataset.label];
    element.setAttribute('aria-label', label);
    if (element instanceof HTMLButtonElement) element.title = label;
  }
  findInput.placeholder = copy.findInPage;
  address.placeholder = copy.placeholder;
  updateStatus();
  renderTabs();
  renderPanel();
}

address.form.addEventListener('submit', (event) => {
  event.preventDefault();
  const option = matches.children[highlighted];
  if (option) return option.click();
  closeMatches();
  window.deck.action('open', address.value);
});

let selectAddressOnClick = false;
let editingAddress = false;
address.addEventListener('focus', () => {
  if (!findBar.hidden) window.deck.action('find-close', 'address');
  // Selecting during touch focus triggers Chromium's selection context menu
  // before click, cancelling the pending Steam keyboard request.
  if (!editingAddress && !selectAddressOnClick) address.select();
  editingAddress = true;
  updateAddressTools();
});
address.addEventListener('pointerdown', (event) => {
  selectAddressOnClick = event.isTrusted && event.isPrimary && event.button === 0 && !editingAddress;
});
address.addEventListener('pointerup', (event) => {
  // A second tap inside a full selection normally opens Chromium's touch menu.
  // Release the highlight before the native mouse events place the caret.
  if (event.isTrusted && event.isPrimary && event.button === 0 && event.pointerType === 'touch' &&
      editingAddress && address.value && address.selectionStart === 0 && address.selectionEnd === address.value.length) {
    address.setSelectionRange(0, 0);
  }
});
address.addEventListener('click', () => {
  // Chromium can place the caret after focus during the first pointer activation.
  if (selectAddressOnClick && address.selectionStart === address.selectionEnd) address.select();
  selectAddressOnClick = false;
});
address.form.addEventListener('focusout', (event) => {
  // A temporary Steam overlay blurs the document but leaves the active control intact.
  if (document.activeElement === event.target) return;
  if (event.target === address) {
    selectAddressOnClick = false;
    editingAddress = false;
    closeMatches();
  }
  // Clear and Go are still part of the edit. Outside the form, show the site's actual URL.
  if (currentState?.visible && !address.form.contains(event.relatedTarget)) address.value = lastURL;
  updateAddressTools(event.relatedTarget);
});
address.addEventListener('pointercancel', () => { selectAddressOnClick = false; });

function finishAddressEdit() {
  editingAddress = false;
  selectAddressOnClick = false;
  const focused = document.activeElement;
  if (address.form.contains(focused)) focused.blur();
  address.value = lastURL;
  closeMatches();
  updateAddressTools();
}
// The page has its own document. Switching to it doesn't clear activeElement
// in the toolbar, whereas a temporary Steam overlay should keep the draft.
window.deck.onPageFocus(finishAddressEdit);

function toggleBookmarkBar() {
  showBookmarks = !showBookmarks;
  localStorage.setItem('bookmark-bar', showBookmarks ? 'on' : 'off');
  updateStatus();
  renderPanel();
}
window.deck.onToggleBookmarkBar(toggleBookmarkBar);

document.querySelectorAll('button[data-action], button[data-panel]').forEach((button) => {
  button.addEventListener('click', () => {
    if (button.dataset.panel) window.deck.action('panel', button.dataset.panel);
    else window.deck.action(button.dataset.action);
  });
});

const findBar = document.getElementById('page-find');
const findInput = document.getElementById('find-input');
const findCount = document.getElementById('find-count');
let findTab;
let findTimer;
let sentQuery;

function submitFind(reverse = false) {
  clearTimeout(findTimer);
  if (findBar.hidden) return;
  const text = findInput.value;
  const advance = !!text && sentQuery === text;
  sentQuery = text;
  window.deck.action('find-text', { tab: findTab, text, advance, reverse });
}

function scheduleFind() {
  clearTimeout(findTimer);
  findCount.textContent = '';
  if (findInput.value) findTimer = setTimeout(submitFind, 70);
  else submitFind();
}
findInput.addEventListener('input', event => {
  if (!event.isComposing) scheduleFind();
});
findInput.addEventListener('compositionend', scheduleFind);
findInput.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.isComposing) return;
  event.preventDefault();
  submitFind(event.shiftKey);
});
findBar.addEventListener('submit', event => {
  event.preventDefault();
  submitFind();
});
document.getElementById('find-previous').addEventListener('click', () => submitFind(true));

window.deck.onPageFind(state => {
  if (state.close) {
    clearTimeout(findTimer);
    findBar.hidden = true;
    findInput.value = '';
    findCount.textContent = '';
    findTab = sentQuery = undefined;
  } else if (state.open && state.tab === currentState.activeId) {
    finishAddressEdit();
    findTab = state.tab;
    findBar.hidden = false;
    findInput.focus();
    findInput.select();
    if (state.keyboard) window.deck.showSteamKeyboard();
  } else if (state.advance) {
    submitFind(state.reverse);
  } else if (state.tab === findTab && sentQuery && sentQuery === findInput.value) {
    findCount.textContent = state.matches ? state.position + ' / ' + state.matches : translations[currentLanguage].noMatch;
  }
});

window.deck.onAddress(() => {
  address.focus();
  address.select();
});
window.deck.onAddressError(() => {
  notice = 'invalid';
  updateStatus();
});
window.deck.onNotice((message) => {
  if (!Object.hasOwn(translations[currentLanguage], message)) return;
  notice = message;
  if (message.startsWith('delete-all-')) deletionNoticeUntil = performance.now() + 5000;
  updateStatus();
});
window.deck.onState((state) => {
  const previousState = currentState;
  const contextChanged = state.activeId !== lastTab || state.panel !== currentState?.panel;
  if (contextChanged) {
    closeMatches();
    if (editingAddress) address.blur();
    if (currentState?.panel === 'downloads') {
      const field = document.getElementById('download-url');
      if (field?.value) downloadDrafts.set(lastTab, field.value);
      if (field) field.value = '';
    }
  }
  if (downloadDrafts.size && (state.activeId !== lastTab || state.tabs.length < currentState.tabs.length)) {
    for (const id of downloadDrafts.keys()) {
      if (!state.tabs.some(tab => tab.id === id)) downloadDrafts.delete(id);
    }
  }
  currentState = state;
  document.documentElement.dataset.theme = state.theme;
  document.body.dataset.toolbarPosition = state.toolbarPosition;
  document.body.dataset.keyboard = state.steamKeyboardOpen ? 'open' : 'closed';
  document.getElementById('steam-menu').hidden = !state.steamMenu;
  document.getElementById('return-to-steam').hidden = !state.deckyLaunch;
  if (state.panel !== 'downloads' || !notice?.startsWith('delete-all-') ||
      performance.now() >= deletionNoticeUntil) notice = undefined;
  const visibleURL = state.visible || state.panel ? state.url : '';
  if (contextChanged || visibleURL !== lastURL) {
    if (contextChanged || !editingAddress || !state.visible) {
      address.value = visibleURL;
    }
    lastURL = visibleURL;
    lastTab = state.activeId;
  }
  document.querySelector('[data-action=back]').disabled = !state.back;
  document.querySelector('[data-action=forward]').disabled = !state.forward;
  reload.disabled = !state.url && !state.loading && !state.failure;
  resume.hidden = !state.url && !state.crashed;
  resume.dataset.action = state.crashed ? 'reload' : 'page';
  renderTabs(previousState);
  renderBookmarkBar(state.bookmarks);
  updateStatus();
  renderPanel();
});

window.deck.onPreferencesError(() => {
  notice = 'preferencesError';
  updateStatus();
});
window.deck.onChromeFocus((control) => {
  document.getElementById(control)?.focus();
});
const browserPanel = document.querySelector('#browser-panel');
let lastToolbarControl;
document.addEventListener('focusin', ({ target }) => {
  if (target instanceof HTMLElement && target.matches('button, input, select') && !browserPanel.contains(target)) {
    lastToolbarControl = target;
  }
});

function focusPanel() {
  if (deleteDialog.open) return keepDownloads.focus();
  (browserPanel.querySelector('button:enabled[data-primary]') || browserPanel.querySelector('button:enabled'))?.focus();
}

window.deck.onPanel(() => {
  focusPanel();
});
window.deck.onChromeFocusRestore(() => {
  const focused = document.activeElement;
  const usable = (control) => control?.isConnected && !control.disabled && control.getClientRects().length > 0;
  if (currentState?.panel) {
    if (!browserPanel.contains(focused) || !usable(focused)) focusPanel();
  } else if (focused === document.body || !usable(focused)) {
    (usable(lastToolbarControl) ? lastToolbarControl : document.getElementById('new-tab'))?.focus();
  }
});

deleteAll.addEventListener('click', () => {
  if (currentState?.panel !== 'downloads' || deleteDialog.open) return;
  const entries = currentState.downloads.filter(entry => entry.terminal)
    .map(({ id, started, state, fileIdentity, fileMtimeNs }) => ({ id, started, state, fileIdentity, fileMtimeNs }));
  if (!entries.length) return;
  const copy = translations[currentLanguage];
  const files = entries.filter(entry => entry.state === 'completed' && entry.fileIdentity && entry.fileMtimeNs).length;
  const history = entries.length - files;
  document.getElementById('delete-summary').textContent = [
    files && (files === 1 ? copy.deleteOneOnDisk : copy.deleteManyOnDisk.replace('{count}', files)),
    history && (history === 1 ? copy.removeOneOnly : copy.removeManyOnly.replace('{count}', history)),
    copy.keepActive,
  ].filter(Boolean).join(' ');
  pendingDeletion = { tab: currentState.activeId, entries };
  deleteDownloadId = undefined;
  renderPanel();
  deleteDialog.showModal();
});
function closeDeleteDialog() {
  pendingDeletion = undefined;
  deleteDialog.close();
}
keepDownloads.addEventListener('click', closeDeleteDialog);
deleteDialog.addEventListener('cancel', () => { pendingDeletion = undefined; });
confirmDeleteAll.addEventListener('click', () => {
  if (!deleteDialog.open || !pendingDeletion || pendingDeletion.tab !== currentState.activeId) return;
  window.deck.action('download-delete-all', pendingDeletion);
  closeDeleteDialog();
  focusPanel();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !event.repeat && !event.isComposing &&
      currentState?.panel === 'downloads' && !deleteDialog.open) window.deck.action('page');
});

address.form.addEventListener('keydown', (event) => {
  if (event.isComposing) return;
  if (!matches.hidden && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
    event.preventDefault();
    highlightMatch(event.key === 'ArrowDown' ? 1 : -1);
  } else if (event.key === 'Escape') {
    event.stopPropagation();
    if (!matches.hidden) return closeMatches();
    finishAddressEdit();
    window.deck.action('page');
  }
});

document.addEventListener('pointerdown', () => { delete document.body.dataset.pad; }, true);
window.deck.onPad(({ accept, cancel, left, right, up, down }) => {
  document.body.dataset.pad = '';
  const focused = document.activeElement;
  if (deleteDialog.open) {
    if (cancel) closeDeleteDialog();
    else if (accept && deleteDialog.contains(focused)) focused.click();
    else if (left) keepDownloads.focus();
    else if (right) confirmDeleteAll.focus();
    return;
  }
  if (cancel && !findBar.hidden) return window.deck.action('find-close');
  if (focused === address && !matches.hidden) {
    if (up || down) return highlightMatch(down ? 1 : -1);
    if (accept && highlighted >= 0) return matches.children[highlighted].click();
    if (cancel) return closeMatches();
  }
  const inPanel = !!currentState?.panel && browserPanel.contains(focused);
  const scope = inPanel ? browserPanel : document;
  const controls = [...scope.querySelectorAll(':is(button, input, select):enabled')]
    .filter((control) => control.getAttribute('role') !== 'option' && control.getClientRects().length > 0);
  if (cancel) {
    if (address.form.contains(focused)) finishAddressEdit();
    window.deck.action('page');
  } else if (accept && (focused === address || focused === findInput)) {
    window.deck.showSteamKeyboard();
  } else if (accept && ['download-url', 'folder-path', 'premium-license'].includes(focused.id)) {
    window.deck.showSteamKeyboard();
  } else if (accept && controls.includes(focused)) {
    focused.click();
  } else if (inPanel && (left || right || up || down)) {
    const controlRows = scope.querySelector('#panel-controls [data-control-row]')
      ? '#panel-controls [data-control-row]' : '#panel-controls';
    const groups = [...scope.querySelectorAll(`.panel-header, ${controlRows}, .panel-row, .download-row, .settings-row, .premium-restore`)]
      .map((row) => [...row.querySelectorAll('button:enabled, input:enabled')].filter(control => control.getClientRects().length))
      .filter((row) => row.length);
    const cardRows = new Map();
    for (const card of scope.querySelectorAll('.preview-card')) {
      const y = card.offsetTop;
      if (!cardRows.has(y)) cardRows.set(y, []);
      cardRows.get(y).push(...card.querySelectorAll('button'));
    }
    groups.push(...cardRows.values());
    const row = groups.findIndex((group) => group.includes(focused));
    if (row < 0) return;
    const column = groups[row].indexOf(focused);
    const target = groups[Math.max(0, Math.min(groups.length - 1, row + Number(down) - Number(up)))];
    const next = target[Math.max(0, Math.min(target.length - 1, column + Number(right) - Number(left)))];
    next?.focus();
  } else if ((up || down) && controls.includes(focused)) {
    const positions = controls.map((control) => {
      const { x, y, width, height } = control.getBoundingClientRect();
      return { control, x: x + width / 2, y: y + height / 2 };
    }).sort((a, b) => a.y - b.y || a.x - b.x);
    const rows = [];
    for (const position of positions) {
      const row = rows.at(-1);
      if (row && position.y - row[0].y <= 12) row.push(position);
      else rows.push([position]);
    }
    const row = rows.findIndex((items) => items.some(({ control }) => control === focused));
    const target = rows[row + (up ? -1 : 1)];
    if (row >= 0 && target) {
      const { x } = positions.find(({ control }) => control === focused);
      target.reduce((nearest, item) =>
        Math.abs(nearest.x - x) <= Math.abs(item.x - x) ? nearest : item).control.focus();
    }
  } else if (left || right || up || down || accept) {
    const index = controls.indexOf(focused);
    const next = index < 0 ? 0 : (index + (left || up ? -1 : 1) + controls.length) % controls.length;
    controls[next]?.focus();
  }
});

setLanguage(localStorage.getItem('language'));

const rateSamples = new WeakMap();
function downloadSize(bytes) {
  const mb = Math.max(0, Number(bytes) || 0) / 1048576;
  if (mb >= 1024) return (mb / 1024).toFixed(2) + ' GB';
  return mb >= 1 ? mb.toFixed(1) + ' MB' : Math.round(mb * 1024) + ' KB';
}

function transferRate(row, { received, state }) {
  if (state !== 'progressing') {
    rateSamples.delete(row);
    return '';
  }
  const time = performance.now();
  const sample = rateSamples.get(row);
  if (!sample || received < sample.received || time - sample.time > 4000) {
    rateSamples.set(row, { time, received });
    return '';
  }
  if (time - sample.time >= 750) {
    const current = (received - sample.received) * 1000 / (time - sample.time);
    sample.speed = sample.speed ? (current + sample.speed) / 2 : current;
    sample.received = received;
    sample.time = time;
  }
  return sample.speed ? ' · ' + downloadSize(sample.speed) + '/s' : '';
}

function updateDownloadMeter(row, entry) {
  const copy = translations[currentLanguage];
  const [, summary, meter] = row.firstElementChild.children;
  const [progress, , percentage] = summary.children;
  const showSize = ['progressing', 'retrying', 'offline', 'paused', 'interrupted', 'saving', 'completed'].includes(entry.state);
  const text = (copy[entry.state] || copy.interrupted) + (showSize ? ' · ' + downloadSize(entry.received) +
    (entry.total > 0 && entry.state !== 'completed' ? ' / ' + downloadSize(entry.total) : '') : '') + transferRate(row, entry);
  if (progress.textContent !== text) progress.textContent = text;
  const known = entry.total > 0;
  const hide = entry.terminal || !known;
  if (percentage.hidden !== hide) percentage.hidden = hide;
  if (!hide) {
    const percent = Math.min(100, Math.floor(entry.received * 100 / entry.total)) + '%';
    if (percentage.textContent !== percent) percentage.textContent = percent;
  }
  if (meter.hidden) return;
  if (known) {
    if (meter.max !== entry.total) meter.max = entry.total;
    meter.value = entry.received;
  } else {
    meter.removeAttribute('max');
    meter.removeAttribute('value');
  }
}

// A transfer tick must not rebuild the toolbar, move keyboard focus or touch completed rows.
window.deck.onDownloadProgress((updates) => {
  if (currentState?.panel !== 'downloads') return;
  const changes = new Map(updates.map(item => [item.id, item]));
  const downloads = currentState.downloads.map(entry => {
    if (entry.terminal || !changes.has(entry.id)) return entry;
    const { received, total } = changes.get(entry.id);
    const next = { ...entry, received, total };
    const row = document.querySelector(`.download-row[data-download-id="${CSS.escape(entry.id)}"]`);
    if (row) updateDownloadMeter(row, next);
    return next;
  });
  currentState = { ...currentState, downloads };
});

function renderPanel() {
  const panel = document.querySelector('#browser-panel');
  const home = document.querySelector('#browser-home');
  const state = currentState;
  const kind = state?.panel;
  if (deleteDialog.open && (kind !== 'downloads' || pendingDeletion?.tab !== state.activeId)) closeDeleteDialog();
  deleteAll.hidden = kind !== 'downloads';
  deleteAll.disabled = deleteAll.hidden || !state.downloads.some(entry => entry.terminal);
  if (kind !== 'settings') clearSiteOrigin = undefined;
  if (kind !== 'downloads') deleteDownloadId = undefined;
  panel.hidden = !kind;
  panel.dataset.kind = kind || '';
  home.hidden = !!kind || !!state?.visible;
  navigation.hidden = false;
  document.body.dataset.navigation = home.hidden ? 'shown' : 'hidden';
  const matchSlot = home.hidden ? toolbarMatches : homeMatches;
  if (matches.parentElement !== matchSlot) matchSlot.append(matches);
  const addressSlot = home.hidden ? toolbarAddress : homeAddress;
  if (addressDock.parentElement !== addressSlot) addressSlot.append(addressDock);
  const statusSlot = kind ? panelStatus : home.hidden ? toolbarStatus : addressDock;
  if (status.parentElement !== statusSlot) statusSlot.append(status);
  for (const button of document.querySelectorAll('[data-panel]')) {
    button.setAttribute('aria-pressed', String(button.dataset.panel === kind));
  }
  if (!kind) {
    panelSignature = undefined;
    return;
  }
  const copy = translations[currentLanguage];
  const marked = state.bookmarks.some((item) => item.url === state.url);
  const content = {
    tabs: [state.tabs, state.activeId, state.canReopenTab], bookmarks: [state.bookmarks, state.url, state.private],
    settings: [state.engine, state.premium, state.blockedPopups, state.blockedRequests, state.videoButton, state.pageZoom,
      state.fullscreen, state.toolbarPosition, state.theme, state.private, state.url, state.canClearSite,
      state.clearingSite, state.steamMenu, clearSiteOrigin, showSuggestions, showBookmarks],
    downloads: [state.activeId, !!state.url, state.downloads, state.downloadFolder, state.premium,
      state.standardDownloadActive, deleteDownloadId],
    premium: [state.premiumAccess, state.purchasePending, state.canManagePremium, state.showKeyboardDownload, state.installKeyboardInDecky],
    'download-folder': state.folderView, videos: state.videoSearch,
  };
  const signature = JSON.stringify([kind, currentLanguage, content[kind]]);
  if (signature === panelSignature) return;
  if (panelSignature === undefined || document.getElementById('panel-items').dataset.renderedPanel !== kind) {
    panel.scrollTop = 0;
  }
  panelSignature = signature;

  const previous = document.activeElement?.dataset.panelControl;
  const controls = document.querySelector('#panel-controls');
  const items = document.querySelector('#panel-items');
  const removeSelector = '[data-panel-control^="remove-download-"]';
  const previousRow = kind === 'downloads' && document.activeElement?.closest('.download-row');
  const previousRemoveIndex = [...items.querySelectorAll(removeSelector)].indexOf(document.activeElement);
  const panelTitle = document.querySelector('#panel-title');
  const panelIcon = { tabs: 'tabs', bookmarks: 'bookmark', downloads: 'download', settings: 'settings',
    'download-folder': 'folder', 'private-close': 'private', videos: 'file-download' }[kind];
  panelTitle.replaceChildren(...(panelIcon ? [icon(panelIcon)] : []), copy[kind]);
  const controlsKey = JSON.stringify([kind, currentLanguage, state.downloadFolder, state.premium]);
  const keepControls = kind === 'downloads' && controls.dataset.key === controlsKey;
  const draft = controls.querySelector('#download-url')?.value;
  if (!keepControls) controls.replaceChildren();
  controls.dataset.key = controlsKey;
  if (kind !== 'downloads' || items.dataset.renderedPanel !== 'downloads') items.replaceChildren();
  items.dataset.renderedPanel = kind;
  items.classList.toggle('preview-grid', kind === 'tabs');

  function button(label, name, fn, primary = false) {
    const control = document.createElement('button');
    control.type = 'button';
    control.textContent = label;
    control.dataset.panelControl = name;
    if (primary) control.dataset.primary = '';
    control.addEventListener('click', fn);
    return control;
  }

  function iconButton(label, image, name, fn) {
    const control = button('', name, fn);
    control.className = 'icon-button';
    control.setAttribute('aria-label', label);
    control.title = label;
    control.append(icon(image));
    return control;
  }

  function hint(label) {
    const line = document.createElement('p');
    line.textContent = label;
    return line;
  }

  function row(open, secondary) {
    const item = document.createElement('div');
    item.className = 'panel-row';
    item.append(open);
    if (secondary) item.append(secondary);
    items.append(item);
  }

  if (kind === 'private-close') {
    controls.append(
      button(copy.keepPrivate, 'keep-private', () => window.deck.action('page'), true),
      button(copy.stopPrivate, 'stop-private', () => window.deck.action('confirm-private-close')),
    );
    items.append(hint(copy.privateWarning));
  } else if (kind === 'tabs') {
    const create = button(copy.newTab, 'new-tab', () => window.deck.action('new-tab'));
    create.prepend(icon('add'));
    create.className = 'panel-primary-button';
    const privateTab = button(state.private ? copy.newRegularTab : copy.newPrivateTab, 'tab-private',
      () => window.deck.action(state.private ? 'new-regular-tab' : 'new-private-tab'));
    privateTab.prepend(icon(state.private ? 'globe' : 'private'));
    controls.append(create, privateTab);
    if (state.canReopenTab) {
      const reopen = button(copy.reopenTab, 'reopen-tab', () => window.deck.action('reopen-tab'));
      reopen.prepend(icon('reopen'));
      controls.append(reopen);
    }
    for (const tab of state.tabs) {
      const selectTab = button(tabLabel(tab, copy), 'tab-' + tab.id,
        () => window.deck.action('switch-tab', tab.id), tab.id === state.activeId);
      const title = selectTab.textContent;
      if (tab.id === state.activeId) selectTab.setAttribute('aria-current', 'true');
      selectTab.title = tab.url || title;
      const frame = document.createElement('span');
      frame.className = 'preview-image';
      if (tab.preview) {
        const image = document.createElement('img');
        image.src = tab.preview;
        image.alt = '';
        frame.append(image);
      } else {
        frame.append(siteMark(tab.url, tab.private));
      }
      const caption = document.createElement('span');
      caption.className = 'preview-caption';
      caption.textContent = title;
      selectTab.replaceChildren(frame, caption);
      const close = iconButton(copy.closeTab + ': ' + title, 'close', 'close-' + tab.id,
        () => window.deck.action('close-tab', tab.id));
      close.classList.add('preview-close');
      const card = document.createElement('div');
      card.className = 'preview-card';
      card.append(selectTab, close);
      items.append(card);
    }
  } else if (kind === 'bookmarks') {
    const save = button(marked ? copy.removeBookmark : copy.saveBookmark, 'bookmark-current',
      () => window.deck.action('bookmark'), true);
    save.disabled = !state.url || state.private;
    save.prepend(icon('star'));
    if (!marked) save.className = 'panel-primary-button';
    controls.append(save);
    if (!state.bookmarks.length) items.append(hint(copy.emptyBookmarks));
    for (const entry of state.bookmarks) {
      const open = button(entry.title, 'open-' + entry.url, () => window.deck.action('open', entry.url), !state.url);
      open.title = entry.url;
      const labels = textSpan('', 'bookmark-label');
      labels.append(textSpan(entry.title || entry.url, 'site-name'), textSpan(siteHost(entry.url), 'site-host'));
      open.replaceChildren(siteMark(entry.url), labels);
      const remove = iconButton(copy.removeBookmark + ': ' + entry.title, 'close', 'remove-' + entry.url,
        () => window.deck.action('remove-bookmark', entry.url));
      row(open, remove);
    }
  } else if (kind === 'premium') {
    const offer = document.createElement('div');
    offer.className = 'premium-offer';
    if (state.premiumAccess) {
      const access = document.createElement('strong');
      access.textContent = state.premiumAccess === 'paid' ? copy.premiumActive : copy.premiumTrial;
      offer.append(access);
    }
    offer.append(hint(copy.premiumDetails));
    controls.append(offer);
    if (state.canManagePremium && state.premiumAccess !== 'paid') {
      const actions = document.createElement('div');
      actions.className = 'premium-offer-actions';
      const buy = button(copy.unlockPremium, 'buy-premium', () => window.deck.action('premium-checkout'), true);
      buy.classList.add('panel-primary-button');
      buy.disabled = state.purchasePending;
      actions.append(buy);
      if (state.premiumAccess !== 'trial') {
        const trial = button(copy.tryPremium, 'try-premium', () => window.deck.action('premium-trial'));
        trial.disabled = state.purchasePending;
        actions.append(trial);
      }
      offer.append(actions);
      const restore = document.createElement('form');
      restore.className = 'premium-restore';
      const heading = document.createElement('h3');
      heading.textContent = copy.premiumRestore;
      const input = document.createElement('input');
      input.id = 'premium-license';
      input.dataset.panelControl = 'premium-license';
      input.autocomplete = 'off';
      input.maxLength = 60;
      input.type = 'password';
      input.placeholder = copy.licenseKey;
      input.setAttribute('aria-label', copy.licenseKey);
      const activate = document.createElement('button');
      activate.type = 'submit';
      activate.textContent = copy.activateLicense;
      activate.dataset.panelControl = 'activate-license';
      activate.disabled = state.purchasePending;
      const recover = button(copy.recoverByEmail, 'recover-email', () => window.deck.action('premium-recover'));
      recover.disabled = state.purchasePending;
      restore.append(heading, input, activate, recover);
      restore.addEventListener('submit', (event) => {
        event.preventDefault();
        if (input.value.trim() && !state.purchasePending) window.deck.action('premium-activate', input.value);
      });
      items.append(restore);
    } else if (!state.premium) offer.append(hint(copy.manageInGamingMode));
    if (state.purchasePending) offer.append(hint(copy.purchaseLoading));

    const companions = document.createElement('section');
    companions.className = 'premium-companions';
    const title = document.createElement('h3');
    title.textContent = copy.keyboardCompanions;
    companions.append(title);
    for (const [name, description, link] of [
      ['Master Keyboard', copy.masterKeyboardTip, state.showKeyboardDownload &&
        button(state.installKeyboardInDecky ? copy.installKeyboard : copy.downloadKeyboard,
          'install-keyboard', () => window.deck.action('download-master-keyboard'))],
      ['Master Keyboard Plasma', copy.plasmaTip, button(copy.viewPlasma, 'view-plasma', () => window.deck.action('plasma-page'))],
    ]) {
      const companion = document.createElement('div');
      companion.className = 'panel-row premium-companion';
      const info = document.createElement('div');
      const nameLabel = document.createElement('strong');
      nameLabel.textContent = name;
      info.append(nameLabel, hint(description));
      companion.append(info);
      if (link) companion.append(link);
      companions.append(companion);
    }
    items.append(companions);
  } else if (kind === 'downloads') {
    if (!keepControls && !state.premium) {
      const tier = document.createElement('div');
      tier.className = 'download-tier';
      tier.dataset.controlRow = '';
      tier.append(hint(copy.standardDownloads),
        button(copy.fasterDownloads, 'download-premium', () => window.deck.action('panel', 'premium')));
      controls.append(tier);
    }
    const upgrade = controls.querySelector('[data-panel-control="download-premium"]');
    if (upgrade) {
      const label = state.standardDownloadActive ? copy.unlockDownloadSpeed : copy.fasterDownloads;
      if (upgrade.textContent !== label) upgrade.textContent = label;
      upgrade.classList.toggle('download-speed-cta', !!state.standardDownloadActive);
    }
    if (!keepControls) {
      const tools = document.createElement('div');
      tools.className = 'download-tools';
      const folder = document.createElement('div');
      folder.className = 'download-location';
      folder.dataset.controlRow = '';
      const location = document.createElement('div');
      const label = document.createElement('strong');
      label.textContent = copy.saveTo;
      const destination = hint('');
      const pathText = document.createElement('bdi');
      pathText.textContent = state.downloadFolder;
      destination.append(pathText);
      destination.className = 'download-path';
      destination.title = state.downloadFolder;
      location.append(label, destination);
      folder.append(location,
        button(copy['download-folder'], 'choose-folder', () => window.deck.action('download-folder')),
        button(copy.downloadFromPage, 'find-videos', () => window.deck.action('find-videos')));
      const form = document.createElement('form');
      form.className = 'download-form';
      form.dataset.controlRow = '';
      const input = document.createElement('input');
      input.id = 'download-url';
      input.dataset.panelControl = 'download-url';
      input.setAttribute('aria-label', copy.downloadURL);
      input.placeholder = copy.downloadLink;
      input.type = 'url';
      input.inputMode = 'url';
      input.value = draft || '';
      const submit = document.createElement('button');
      submit.type = 'submit';
      submit.dataset.panelControl = 'start-download';
      submit.dataset.primary = '';
      submit.className = 'panel-primary-button';
      submit.textContent = copy.addDownload;
      form.append(input, submit, button(copy.pasteDownload, 'paste-download',
        () => window.deck.action('download-paste')));
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        if (!input.value.trim()) return;
        window.deck.action('download-url', input.value);
        input.value = '';
      });
      folder.querySelector('[data-panel-control="choose-folder"]').prepend(icon('folder'));
      form.querySelector('[data-panel-control="start-download"]').prepend(icon('download'));
      tools.append(form, folder);
      controls.prepend(tools);
    }
    if (downloadDrafts.has(state.activeId)) {
      controls.querySelector('#download-url').value = downloadDrafts.get(state.activeId);
      downloadDrafts.delete(state.activeId);
    }
    controls.querySelector('[data-panel-control=find-videos]').disabled = !state.url;
    const existingRows = new Map([...items.children].map((row) => [row.dataset.downloadId, row]));
    const rows = [];
    for (const entry of state.downloads) {
      let row = existingRows.get(entry.id);
      if (!row) {
        row = document.createElement('div');
        row.className = 'download-row';
        row.dataset.downloadId = entry.id;
        const details = document.createElement('div');
        const summary = document.createElement('div');
        summary.className = 'download-summary';
        const connections = document.createElement('span');
        connections.className = 'download-connections';
        summary.append(hint(''), connections, document.createElement('span'));
        details.append(document.createElement('strong'), summary, document.createElement('progress'));
        row.append(details);
      }
      existingRows.delete(entry.id);
      const details = row.firstElementChild;
      const [title, summary, meter] = details.children;
      const connections = summary.children[1];
      title.textContent = entry.name || copy.driveFile;
      title.title = entry.file || title.textContent;
      const ext = title.textContent.match(/\.([a-z0-9]{1,4})$/i)?.[1].toUpperCase();
      row.dataset.extension = ext || 'FILE';
      row.dataset.state = entry.state;
      connections.hidden = !(entry.connections > 1);
      if (!connections.hidden) connections.textContent = copy.connections.replace('{count}', entry.connections);
      meter.hidden = entry.terminal || entry.state === 'drive-confirm';
      if (!meter.hidden) meter.setAttribute('aria-label', title.textContent);
      updateDownloadMeter(row, entry);

      const commands = new Map();
      const command = (action, label, name = action + entry.id) => commands.set(name, [action, copy[label]]);
      let confirmation = details.querySelector('.delete-download-confirm');
      if (deleteDownloadId === entry.id && entry.state === 'completed') {
        if (!confirmation) {
          confirmation = hint('');
          confirmation.className = 'delete-download-confirm';
          details.append(confirmation);
        }
        confirmation.textContent = copy.confirmDeleteFile + ' ' + entry.file;
        command('keep-file', 'cancel');
        command('delete', 'deleteFile');
      } else if (entry.terminal) {
        if (entry.state === 'completed') command('reveal', 'showFile');
        else if (entry.url) command('retry', 'retry');
        if (entry.state === 'completed' && entry.fileIdentity) command('confirm-delete', 'deleteFile');
        else command('remove', 'removeDownload', 'remove-download-' + entry.id);
      } else if (entry.state !== 'saving') {
        if (entry.state === 'drive-confirm') command('confirm', 'driveConfirmInTab');
        else if (['progressing', 'retrying', 'offline'].includes(entry.state) && entry.kind !== 'youtube') command('pause', 'pause');
        else if (entry.canResume) command('resume', 'resumeDownload');
        command('cancel', 'cancel');
      }
      if (deleteDownloadId !== entry.id) confirmation?.remove();
      const buttons = new Map();
      for (const control of [...row.children].slice(1)) {
        const name = control.dataset.panelControl;
        if (commands.has(name)) buttons.set(name, control);
        else control.remove();
      }
      let previousButton = details;
      for (const [name, [action, label]] of commands) {
        const control = buttons.get(name) || button(label, name, () => {
          if (action === 'confirm-delete' || action === 'keep-file') {
            deleteDownloadId = action === 'confirm-delete' ? entry.id : undefined;
            renderPanel();
            const next = (deleteDownloadId ? 'keep-file' : 'confirm-delete') + entry.id;
            row.querySelector(`[data-panel-control="${CSS.escape(next)}"]`)?.focus();
          } else {
            if (action === 'delete') {
              deleteDownloadId = undefined;
              renderPanel();
              row.querySelector('button')?.focus();
            }
            window.deck.action('download-' + action, entry.id);
          }
        });
        control.classList.toggle('delete-file', action === 'delete');
        if (label !== control.textContent) control.textContent = label;
        if (action === 'remove') control.setAttribute('aria-label', copy.removeDownloadEntry + ' · ' + title.textContent);
        if (previousButton.nextElementSibling !== control) row.insertBefore(control, previousButton.nextElementSibling);
        previousButton = control;
      }
      rows.push(row);
    }
    for (const row of existingRows.values()) row.remove();
    let nextRow = items.firstElementChild;
    for (const row of rows) {
      if (row === nextRow) nextRow = nextRow.nextElementSibling;
      else items.insertBefore(row, nextRow);
    }
    if (!rows.length) {
      const empty = hint(copy.noDownloads);
      empty.className = 'download-empty';
      items.append(empty);
    }
  } else if (kind === 'videos') {
    const result = state.videoSearch;
    if (result?.pending) items.append(hint(copy.lookingForVideos));
    else if (!result?.sources.length) items.append(hint(copy.noVideos));
    else {
      for (const [index, source] of result.sources.entries()) {
        const download = button(source.name, 'video-' + index,
          () => window.deck.action('download-video', source.url), index === 0);
        download.title = source.url;
        row(download);
      }
    }
  } else if (kind === 'download-folder') {
    const folder = state.folderView;
    const browse = (directory) => window.deck.action('folder-browse', directory);
    const choose = button(copy.selectFolder, 'choose-current', () => window.deck.action('folder-select'), true);
    choose.disabled = folder.inaccessible;
    const pathForm = document.createElement('form');
    pathForm.className = 'folder-path-form';
    const address = document.createElement('input');
    address.id = 'folder-path';
    address.dataset.panelControl = 'folder-path';
    address.setAttribute('aria-label', copy.folderPath);
    address.value = folder.path;
    const go = document.createElement('button');
    go.type = 'submit';
    go.dataset.panelControl = 'go-folder';
    go.textContent = copy.goToFolder;
    pathForm.append(address, go);
    pathForm.addEventListener('submit', (event) => {
      event.preventDefault();
      browse(address.value);
    });
    controls.append(button(copy.parentFolder, 'parent-folder', () => browse(folder.parent)), pathForm,
      ...folder.shortcuts.map(({ key, path }) => button(copy[key], key, () => browse(path))),
      button(copy.systemFolder, 'system-folder', () => window.deck.action('system-folder')), choose);
    if (folder.inaccessible) items.append(hint(copy.folderUnavailable));
    for (const child of folder.entries) {
      const open = button(child.name, 'folder-' + child.path, () => browse(child.path));
      open.className = 'folder-entry';
      open.prepend(icon('folder'));
      row(open);
    }
  } else {
    function group(label) {
      const section = document.createElement('section');
      section.className = 'settings-group';
      const heading = document.createElement('h3');
      heading.textContent = label;
      section.append(heading);
      items.append(section);
      return section;
    }

    function setting(section, label, options) {
      const line = document.createElement('div');
      line.className = 'settings-row';
      const name = document.createElement('span');
      name.textContent = label;
      const actions = document.createElement('div');
      actions.className = 'settings-options';
      actions.append(...options);
      line.append(name, actions);
      section.append(line);
    }

    function toggle(section, label, id, enabled, fn) {
      const control = button(enabled ? copy.on : copy.off, id, fn);
      control.setAttribute('aria-pressed', String(enabled));
      control.setAttribute('aria-label', label);
      control.className = 'switch';
      setting(section, label, [control]);
    }


    const appearance = group(copy.appearance);
    setting(appearance, copy.language, Object.entries({en: 'English', vi: 'Tiếng Việt'}).map(([id, label]) => {
      const option = button(label, 'language-' + id, () => {
        localStorage.setItem('language', id);
        setLanguage(id);
      }, id === currentLanguage);
      option.setAttribute('aria-pressed', String(id === currentLanguage));
      return option;
    }));
    if (state.pageZoom) {
      const { percent, smaller, larger } = state.pageZoom;
      function zoomButton(label, action, title, enabled) {
        const control = button(label, 'zoom-' + action, () => window.deck.action('page-zoom', action));
        control.title = title;
        control.setAttribute('aria-label', action === 'reset' ? label + ', ' + title : title);
        control.disabled = !enabled;
        return control;
      }
      setting(appearance, copy.pageZoom, [
        zoomButton('−', 'out', copy.zoomOut, smaller),
        zoomButton(percent + '%', 'reset', copy.zoomReset, true),
        zoomButton('+', 'in', copy.zoomIn, larger),
      ]);
    }
    setting(appearance, copy.toolbarPosition,
      ['top', 'bottom'].map((position) => {
        const option = button(position === 'top' ? copy.toolbarTop : copy.toolbarBottom, 'toolbar-' + position,
          () => window.deck.action('toolbar-position', position));
        option.setAttribute('aria-pressed', String(position === state.toolbarPosition));
        return option;
      }));
    setting(appearance, copy.theme, ['dark', 'light'].map((theme) => {
      const option = button(copy[theme + 'Theme'], 'theme-' + theme,
        () => window.deck.action('theme', theme));
      option.setAttribute('aria-pressed', String(theme === state.theme));
      return option;
    }));
    toggle(appearance, copy.fullscreen, 'fullscreen', state.fullscreen, () => window.deck.action('fullscreen'));

    toggle(appearance, copy.bookmarkBar, 'show-bookmarks', showBookmarks, toggleBookmarkBar);
    toggle(appearance, copy.suggestedSites, 'show-suggested-sites', showSuggestions, () => {
      showSuggestions = !showSuggestions;
      localStorage.setItem('suggested-sites', showSuggestions ? 'on' : 'off');
      renderBookmarkBar(currentState.bookmarks);
      renderPanel();
    });

    const search = group(copy.search);
    if (state.canClearSite) {
      setting(search, copy.findInPage, [button(copy.search, 'find-in-page', () => window.deck.action('find', 'touch'))]);
    }
    setting(search, copy.searchEngine, Object.entries(engines)
      .map(([id, label]) => {
        const engine = button(label, id, () => window.deck.action('engine', id));
        engine.setAttribute('aria-pressed', String(id === state.engine));
        return engine;
      }));

    const privacy = group(copy.privacy);
    setting(privacy, state.premium ? copy.adblockOn : copy.adblockLocked,
      [button(copy.premium, 'settings-premium', () => window.deck.action('panel', 'premium'))]);
    if (state.premium && state.blockedPopups) privacy.append(hint(copy.popupCount.replace('{count}', state.blockedPopups)));
    if (state.premium && state.blockedRequests) privacy.append(hint(copy.adRequestCount.replace('{count}', state.blockedRequests)));
    setting(privacy, copy.privateSession, [
      button(state.private ? copy.newRegularTab : copy.newPrivateTab, 'private-mode',
        () => window.deck.action(state.private ? 'new-regular-tab' : 'new-private-tab')),
    ]);
    if (state.canClearSite) {
      const site = new URL(state.url);
      if (clearSiteOrigin === site.origin) {
        const cancel = button(copy.cancel, 'cancel-clear-site', () => {
          clearSiteOrigin = undefined;
          renderPanel();
          items.querySelector('[data-panel-control=clear-site]')?.focus();
        });
        const confirm = button(copy.clear, 'confirm-clear-site', () => {
          clearSiteOrigin = undefined;
          window.deck.action('clear-site', site.origin);
        });
        setting(privacy, copy.confirmSite.replace('{site}', site.host), [cancel, confirm]);
      } else {
        const clear = button(state.clearingSite ? copy.clearing : copy.clearSite, 'clear-site', () => {
          clearSiteOrigin = site.origin;
          renderPanel();
          items.querySelector('[data-panel-control=cancel-clear-site]')?.focus();
        });
        clear.disabled = state.clearingSite;
        setting(privacy, site.host, [clear]);
      }
    }
    const video = group(copy.media);
    toggle(video, copy.videoButton, 'video-button', state.videoButton, () => window.deck.action('video-button'));
    if (state.steamMenu) {
      const quit = button(copy.quitBrowser, 'quit-browser', () => window.deck.action('quit-browser'));
      quit.prepend(icon('return'));
      row(quit);
    }
    items.append(hint('Master Collection by Vincent'));
  }
  if (previous) {
    const available = [...panel.querySelectorAll(':is(button,input):enabled[data-panel-control]')];
    let next = available.find((button) => button.dataset.panelControl === previous);
    if (!next && (previous === 'zoom-in' || previous === 'zoom-out')) {
      next = panel.querySelector('[data-panel-control="zoom-reset"]');
    }
    if (!next && previousRemoveIndex >= 0 && kind === 'downloads') {
      const removals = items.querySelectorAll(removeSelector);
      next = removals[Math.min(previousRemoveIndex, removals.length - 1)];
    }
    // Pause and Resume replace one another. Keep controller focus on this transfer.
    if (!next && previousRow?.isConnected) next = previousRow.querySelector('button:enabled');
    const target = next || available[0];
    if (target && target !== document.activeElement) target.focus();
  }
}

function tabLabel(tab, copy) {
  const name = tab.title || tab.url;
  if (tab.private) return name ? copy.privateTab + ' · ' + name : copy.privateTab;
  return name || copy.newTab;
}

function renderTabs(previous) {
  if (!currentState) return;
  const { tabs, activeId } = currentState;
  // Progress messages and panel thumbnails do not change the tab strip.
  if (previous?.activeId === activeId && previous.tabs.length === tabs.length &&
      tabs.every((tab, i) => {
        const before = previous.tabs[i];
        return tab.id === before.id && tab.title === before.title && tab.url === before.url && tab.private === before.private;
      })) return;
  const count = document.getElementById('tabs-count');
  if (count.textContent !== String(tabs.length)) count.textContent = tabs.length;
  const copy = translations[currentLanguage];
  const rows = new Map([...tabList.children].map((element) => [Number(element.dataset.id), element]));
  let reveal;
  let nextTab = tabList.firstElementChild;
  for (const tab of tabs) {
    let row = rows.get(tab.id);
    if (!row) {
      row = document.createElement('div');
      row.className = 'tab';
      row.dataset.id = tab.id;
      const open = document.createElement('button');
      open.className = 'tab-open';
      open.type = 'button';
      open.addEventListener('click', () => window.deck.action('switch-tab', tab.id));
      const close = document.createElement('button');
      close.className = 'icon-button tab-close';
      close.type = 'button';
      close.append(icon('close'));
      close.addEventListener('click', () => window.deck.action('close-tab', tab.id));
      row.append(open, close);
    }
    // Reopened tabs can return in the middle of the strip.
    if (row !== nextTab) tabList.insertBefore(row, nextTab);
    nextTab = row.nextElementSibling;
    const [open, close] = row.children;
    const title = tabLabel(tab, copy);
    const current = tab.id === activeId;
    if (current && !row.classList.contains('tab-active')) reveal = row;
    row.classList.toggle('tab-active', current);
    const identity = tab.private ? 'private' : 'site:' + siteHost(tab.url);
    if (open.dataset.site !== identity) {
      open.dataset.site = identity;
      open.replaceChildren(siteMark(tab.url, tab.private), textSpan(title, 'site-name'));
    } else if (open.lastChild.textContent !== title) open.lastChild.textContent = title;
    open.title = title;
    if (current) open.setAttribute('aria-current', 'true');
    else open.removeAttribute('aria-current');
    close.title = copy.closeTab;
    close.setAttribute('aria-label', copy.closeTab + ': ' + title);
    rows.delete(tab.id);
  }
  for (const row of rows.values()) row.remove();
  if (reveal) revealTab(reveal);
}

function revealTab(row) {
  if (!row) return;
  const tab = row.getBoundingClientRect();
  const strip = tabList.getBoundingClientRect();
  if (tab.left < strip.left) tabList.scrollLeft += tab.left - strip.left;
  else if (tab.right > strip.right) tabList.scrollLeft += tab.right - strip.right;
}

// The tab strip gets narrower when the address moves to the new tab page.
new ResizeObserver(() => revealTab(tabList.querySelector('.tab-active'))).observe(tabList);

// Mouse wheels and the right stick send vertical deltas even over a horizontal strip.
for (const strip of [tabList, bookmarkLinks, toolbarMatches]) {
  strip.addEventListener('wheel', (event) => {
    if (event.deltaX || !event.deltaY || event.ctrlKey || event.shiftKey) return;
    const area = strip === toolbarMatches ? matches : strip;
    if (area.scrollWidth <= area.clientWidth) return;
    event.preventDefault();
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 40 :
      event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? area.clientWidth : 1;
    area.scrollLeft += event.deltaY * unit;
  }, { passive: false });
}

tabList.addEventListener('auxclick', (event) => {
  if (!event.isTrusted || event.button !== 1) return;
  const row = event.target.closest('.tab');
  if (!row) return;
  event.preventDefault();
  window.deck.action('close-tab', Number(row.dataset.id));
});

tabList.addEventListener('contextmenu', (event) => {
  const row = event.target.closest('.tab');
  if (!event.isTrusted || !row) return;
  event.preventDefault();
  window.deck.action('tab-menu', {
    id: Number(row.dataset.id),
    x: event.clientX,
    y: event.clientY,
  });
});
