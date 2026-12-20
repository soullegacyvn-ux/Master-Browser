const container = document.querySelector('#commands');
const translations = {
  en: {
    menu: 'Page menu', 'open-link': 'Open link in new tab', 'copy-link': 'Copy link address',
    cut: 'Cut', copy: 'Copy', paste: 'Paste', 'select-all': 'Select all',
    back: 'Back', forward: 'Forward', reload: 'Reload', find: 'Find in page',
    tabMenu: 'Tab menu', 'tab-new': 'New tab', 'tab-duplicate': 'Duplicate tab',
    'tab-reload': 'Reload tab', 'tab-copy-link': 'Copy tab address', 'tab-close': 'Close tab',
  },
  vi: {
    menu: 'Menu trang', 'open-link': 'Mở liên kết trong tab mới', 'copy-link': 'Sao chép địa chỉ liên kết',
    cut: 'Cắt', copy: 'Sao chép', paste: 'Dán', 'select-all': 'Chọn tất cả',
    back: 'Quay lại', forward: 'Đi tới', reload: 'Tải lại', find: 'Tìm trong trang',
    tabMenu: 'Menu tab', 'tab-new': 'Tab mới', 'tab-duplicate': 'Nhân bản tab',
    'tab-reload': 'Tải lại tab', 'tab-copy-link': 'Sao chép địa chỉ tab', 'tab-close': 'Đóng tab',
  },
};

function move(direction) {
  const buttons = [...container.querySelectorAll('button')];
  if (!buttons.length) return;
  const index = buttons.indexOf(document.activeElement);
  buttons[(index + direction + buttons.length) % buttons.length].focus();
}

window.contextMenu.show(({ sections, surface, language, theme }) => {
  const locale = language === 'vi' ? 'vi' : 'en';
  const labels = translations[locale];
  document.documentElement.lang = locale;
  document.documentElement.dataset.theme = theme;
  container.setAttribute('aria-label', surface === 'chrome' ? labels.tabMenu : labels.menu);
  container.replaceChildren(...sections.map((section) => {
    const group = document.createElement('div');
    group.setAttribute('role', 'group');
    for (const command of section) {
      const item = document.createElement('button');
      item.type = 'button';
      item.setAttribute('role', 'menuitem');
      item.dataset.command = command;
      item.textContent = labels[command];
      item.addEventListener('click', () => window.contextMenu.run(command));
      group.append(item);
    }
    return group;
  }));
  container.querySelector('button')?.focus();
});

window.contextMenu.onPad(({ accept, cancel, up, down }) => {
  if (cancel) window.contextMenu.run('dismiss');
  else if (up || down) move(up ? -1 : 1);
  else if (accept && container.contains(document.activeElement)) document.activeElement.click();
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') window.contextMenu.run('dismiss');
  else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') move(event.key === 'ArrowUp' ? -1 : 1);
  else return;
  event.preventDefault();
});
