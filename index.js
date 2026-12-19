import { chat, chat_metadata, eventSource, event_types, showMoreMessages } from '../../../../script.js';
import { saveMetadataDebounced } from '../../../extensions.js';
import { Popup, POPUP_TYPE } from '../../../popup.js';
import { DOMPurify, Handlebars } from '../../../../lib.js';
import { executeSlashCommands } from '../../../slash-commands.js';
import { SlashCommandParser } from '../../../slash-commands/SlashCommandParser.js';
import { SlashCommand } from '../../../slash-commands/SlashCommand.js';
import { ARGUMENT_TYPE, SlashCommandArgument } from '../../../slash-commands/SlashCommandArgument.js';
import { t } from '../../../i18n.js';

const MAX_BOOKMARKS = 75;
const LARGE_CHAT_THRESHOLD = 1000;
const CHUNK_SIZE = 30;
const CHUNK_DELAY = 10;

let currentBookmarkPopup = null;
let sortAscending = true;

const MESSAGE_BOOKMARK_BUTTON_CLASS = 'st-message-bookmark-create';

const bookmarksTemplate = Handlebars.compile(`
    <h3>🔖 ${t`Bookmarks`} ({{bookmarks.length}}/{{maxBookmarks}})</h3>
    <div class="popup-content">⚠️ ${t`Caution: going back more than 500 messages usually results in a long wait time as the chat messages need to be loaded into memory and the page has to be redrawn. Please be patient if you need to go back that far! Consider scrolling to the top of the chat and helping the extension along by clicking "Show More Messages" to load them manually. Once loaded, the chat will be responsive.`}</div>

    <div class="flex-container marginTop5" style="justify-content: center;">
        <button id="stmb-sort-toggle" class="menu_button menu_button_icon inline-flex interactable">
            {{#if sortAscending}}<i class="fa-solid fa-sort-asc"></i> ${t`Sort bookmarks in ascending order`}{{else}}<i class="fa-solid fa-sort-desc"></i> ${t`Sort bookmarks in descending order`}{{/if}}
        </button>
    </div>

    <div class="popup-content marginBot10"><small>${t`Status indicators: 🟢 = Loaded (fast), 🟡 = Loading required (slight wait), 🔴 = Heavy loading (long wait)`}</small></div>

    {{#if bookmarks.length}}
        <div class="flex-container flexFlowColumn spaceBetween">
            {{#each bookmarks}}
            <div class="bookmark-item flex-container alignItemsCenter padding8 marginTopBot5 stmb-box" data-message-num="{{messageNum}}" data-title="{{title}}">
                <div title="{{loadStatus.tooltip}}" class="bookmark-content flex1 cursor-pointer marginTopBot5" data-message="{{messageNum}}">
                    {{loadStatus.indicator}} #{{messageNum}} - {{title}}
                </div>
                <div class="flex-container">
                    <button class="menu_button fa-solid fa-edit interactable edit-bookmark" data-index="{{@index}}" title="${t`Edit bookmark`}"></button>
                    <button class="menu_button fa-solid fa-trash interactable red_button delete-bookmark" data-index="{{@index}}" title="${t`Delete bookmark`}"></button>
                </div>
            </div>
            {{/each}}
        </div>
    {{else}}
        <div class="info-block warning">
            <span>${t`No bookmarks found. Create your first bookmark to get started!`}</span>
        </div>
    {{/if}}
    <div class="flex-container marginTop5" style="justify-content: center;">
        <button id="stmb-create-bookmark" class="menu_button menu_button_icon inline-flex interactable"><i class="fa-solid fa-plus"></i>  ${t`Create New Bookmark`}</button>
    </div>
`);


async function navigateToBookmarkAsync(messageNum) {
    const firstDisplayedMesId = $('#chat').children('.mes').first().attr('mesid');
    const firstDisplayedMessageId = Number(firstDisplayedMesId) || chat.length;

    if (messageNum >= firstDisplayedMessageId) {
        scrollToMessage(messageNum);
        return;
    }

    const messagesToLoad = firstDisplayedMessageId - messageNum;

    if (chat.length > LARGE_CHAT_THRESHOLD && messagesToLoad > CHUNK_SIZE) {
        await loadMessagesInChunks(messagesToLoad, messageNum);
    } else {
        await showMoreMessages(messagesToLoad);
        await new Promise(resolve => setTimeout(resolve, 100));
        scrollToMessage(messageNum);
    }
}

async function loadMessagesInChunks(totalToLoad, targetMessageNum) {
    let loaded = 0;
    let progressToast = null;

    try {
        progressToast = toastr.info(t`Loading messages... ${0}/${totalToLoad}`, t`Bookmarks`, {
            timeOut: 0,
            preventDuplicates: true,
            progressBar: true
        });

        while (loaded < totalToLoad) {
            const chunkSize = Math.min(CHUNK_SIZE, totalToLoad - loaded);

            await showMoreMessages(chunkSize);
            loaded += chunkSize;

            if (progressToast && progressToast.length > 0) {
                progressToast.find('.toast-message').text(t`Loading messages... ${loaded}/${totalToLoad}`);

                const progress = (loaded / totalToLoad) * 100;
                progressToast.find('.toast-progress').css('width', `${progress}%`);
            }

            if (loaded < totalToLoad) {
                await new Promise(resolve => setTimeout(resolve, CHUNK_DELAY));
            }
        }

        if (progressToast && progressToast.length > 0) {
            progressToast.find('.toast-message').text(`Scrolling to message ${targetMessageNum}...`);
            progressToast.find('.toast-progress').css('width', '100%');
        }

        await new Promise(resolve => setTimeout(resolve, 100));

        scrollToMessage(targetMessageNum);

        await new Promise(resolve => setTimeout(resolve, 1000));

        if (progressToast) {
            toastr.clear(progressToast);
        }

        toastr.success(t`Jumped to message ${targetMessageNum}`, t`Bookmarks`);

    } catch (error) {
        if (progressToast) {
            toastr.clear(progressToast);
        }
        toastr.error(t`Failed to navigate to bookmark: ${error.message}`, t`Bookmarks`);
    }
}

function scrollToMessage(messageNum) {
    const chatContainer = document.getElementById('chat');
    const messageElement = document.querySelector(`#chat .mes[mesid="${messageNum}"]`);

    if (messageElement && chatContainer) {
        const containerRect = chatContainer.getBoundingClientRect();
        const elementRect = messageElement.getBoundingClientRect();
        const scrollPosition = elementRect.top - containerRect.top + chatContainer.scrollTop;

        chatContainer.scrollTo({
            top: scrollPosition,
            behavior: 'smooth',
        });

        $(messageElement).addClass('bookmark-highlight');
        setTimeout(() => {
            $(messageElement).removeClass('bookmark-highlight');
        }, 2000);

    } else {
        toastr.warning(t`Could not scroll to message ${messageNum}. It may not be rendered yet.`, t`Bookmarks`);
    }
}

async function loadBookmarks() {
    try {
        const bookmarks = chat_metadata?.bookmarks || [];
        return { success: true, bookmarks: Array.isArray(bookmarks) ? bookmarks : [] };
    } catch (error) {
        return { success: false, error: error.message, bookmarks: [] };
    }
}

async function saveBookmarks(bookmarks) {
    try {
        chat_metadata.bookmarks = bookmarks;
        saveMetadataDebounced();
        return { success: true };
    } catch (error) {
        return { success: false, error: error.message };
    }
}

async function createBookmark(messageNum, title) {
    try {
        if (typeof messageNum !== 'number' || messageNum < 0) {
            return { success: false, error: t`Invalid message number` };
        }

        if (!title || typeof title !== 'string' || !title.trim()) {
            return { success: false, error: t`Title is required` };
        }

        if (messageNum >= chat.length) {
            return { success: false, error: t`Message number does not exist` };
        }

        if (chat.length === 0) {
            return { success: false, error: t`No messages available to bookmark` };
        }

        const loadResult = await loadBookmarks();
        if (!loadResult.success) {
            return { success: false, error: loadResult.error };
        }

        const bookmarks = loadResult.bookmarks;

        if (bookmarks.length >= MAX_BOOKMARKS) {
            return { success: false, error: t`Maximum ${MAX_BOOKMARKS} bookmarks reached. Please delete some bookmarks first.` };
        }

        const newBookmark = {
            messageNum: messageNum,
            title: title.trim()
        };

        bookmarks.push(newBookmark);

        bookmarks.sort((a, b) => a.messageNum - b.messageNum);

        const saveResult = await saveBookmarks(bookmarks);
        if (!saveResult.success) {
            return { success: false, error: saveResult.error };
        }

        return { success: true, bookmark: newBookmark };

    } catch (error) {
        return { success: false, error: error.message };
    }
}

function addBookmarkMessageActions(messageId = null) {
    const selector = messageId === null
        ? '#chat .mes'
        : `#chat .mes[mesid="${messageId}"]`;

    document.querySelectorAll(selector).forEach((messageElement) => {
        const extraMesButtons = messageElement.querySelector('.extraMesButtons');
        if (!extraMesButtons || extraMesButtons.querySelector(`.${MESSAGE_BOOKMARK_BUTTON_CLASS}`)) {
            return;
        }

        const bookmarkButton = document.createElement('div');
        bookmarkButton.className = `mes_button ${MESSAGE_BOOKMARK_BUTTON_CLASS} fa-solid fa-book-bookmark`;
        bookmarkButton.title = t`Create bookmark`;
        bookmarkButton.dataset.i18n = '[title]Create bookmark';
        extraMesButtons.prepend(bookmarkButton);
    });
}

function getDefaultBookmarkTitle(messageNum) {
    const message = chat[messageNum];
    const rawText = message?.mes || '';
    const plainText = $('<div></div>').html(rawText).text().replace(/\s+/g, ' ').trim();

    return plainText ? plainText.slice(0, 60) : t`Message ${messageNum}`;
}

async function handleCreateBookmarkForMessage(messageNum) {
    if (isNaN(messageNum) || messageNum < 0) {
        toastr.error(t`Invalid message number`, t`Bookmarks`);
        return;
    }

    const title = prompt(t`Enter bookmark title:`, getDefaultBookmarkTitle(messageNum));
    if (title === null) {
        return;
    }

    if (!title.trim()) {
        toastr.error(t`Title is required`, t`Bookmarks`);
        return;
    }

    const result = await createBookmark(messageNum, title.trim());
    if (result.success) {
        refreshBookmarkPopup();
        toastr.success(t`Bookmark created`, t`Bookmarks`);
    } else {
        toastr.error(result.error, t`Bookmarks`);
    }
}

async function updateBookmark(originalMessageNum, originalTitle, newMessageNum, newTitle) {
    try {
        const loadResult = await loadBookmarks();
        if (!loadResult.success) {
            return { success: false, error: loadResult.error };
        }

        const bookmarks = loadResult.bookmarks;

        const bookmarkIndex = bookmarks.findIndex(b =>
            b.messageNum === originalMessageNum && b.title === originalTitle
        );

        if (bookmarkIndex === -1) {
            return { success: false, error: t`Bookmark not found` };
        }

        if (typeof newMessageNum !== 'number' || newMessageNum < 0) {
            return { success: false, error: t`Invalid message number` };
        }

        if (!newTitle || typeof newTitle !== 'string' || !newTitle.trim()) {
            return { success: false, error: t`Title is required` };
        }

        if (newMessageNum >= chat.length) {
            return { success: false, error: t`Message number does not exist` };
        }

        bookmarks[bookmarkIndex] = {
            messageNum: newMessageNum,
            title: newTitle.trim()
        };

        bookmarks.sort((a, b) => a.messageNum - b.messageNum);

        const saveResult = await saveBookmarks(bookmarks);
        if (!saveResult.success) {
            return { success: false, error: saveResult.error };
        }

        return { success: true };

    } catch (error) {
        return { success: false, error: error.message };
    }
}

async function deleteBookmark(messageNum, title) {
    try {
        const loadResult = await loadBookmarks();
        if (!loadResult.success) {
            return { success: false, error: loadResult.error };
        }

        const bookmarks = loadResult.bookmarks;

        const bookmarkIndex = bookmarks.findIndex(b =>
            b.messageNum === messageNum && b.title === title
        );

        if (bookmarkIndex === -1) {
            return { success: false, error: t`Bookmark not found` };
        }

        bookmarks.splice(bookmarkIndex, 1);

        const saveResult = await saveBookmarks(bookmarks);
        if (!saveResult.success) {
            return { success: false, error: saveResult.error };
        }

        return { success: true };

    } catch (error) {
        return { success: false, error: error.message };
    }
}

function calculateLoadStatus(messageNum) {
    const firstDisplayedMesId = $('#chat').children('.mes').first().attr('mesid');
    const firstDisplayedMessageId = Number(firstDisplayedMesId) || chat.length;

    if (messageNum >= firstDisplayedMessageId) {
        return {
            indicator: '🟢',
            status: 'loaded',
            tooltip: t`Message is loaded - instant navigation`
        };
    }

    const messagesToLoad = firstDisplayedMessageId - messageNum;

    if (messagesToLoad >= 500) {
        return {
            indicator: '🔴',
            status: 'heavy',
            tooltip: t`Requires loading ${messagesToLoad} messages - will be slow`
        };
    }

    return {
        indicator: '🟡',
        status: 'loading',
        tooltip: t`Requires loading ${messagesToLoad} messages - may take a moment`
    };
}

async function showBookmarksPopup() {
    try {
        const loadResult = await loadBookmarks();
        if (!loadResult.success) {
            toastr.error(loadResult.error, t`Bookmarks`);
            return;
        }

        const bookmarks = loadResult.bookmarks;
        sortBookmarks(bookmarks, sortAscending);

        const bookmarksWithStatus = bookmarks.map(bookmark => ({
            ...bookmark,
            loadStatus: calculateLoadStatus(bookmark.messageNum)
        }));

        const templateData = {
            bookmarks: bookmarksWithStatus,
            maxBookmarks: MAX_BOOKMARKS,
            sortAscending: sortAscending
        };

        const content = DOMPurify.sanitize(bookmarksTemplate(templateData));

        const customButtons = [
            {
                text: `🔄 ${t`Refresh`}`,
                result: null,
                classes: ['menu_button'],
                action: () => {
                    refreshBookmarkPopup();
                }
            }
        ];

        const popupOptions = {
            wide: true,
            large: true,
            allowVerticalScrolling: true,
            customButtons: customButtons,
            okButton: t`Close`,
            onClose: handleBookmarkPopupClose
        };

        currentBookmarkPopup = new Popup(content, POPUP_TYPE.TEXT, `🔖 ${t`Bookmarks`}`, popupOptions);
        setupBookmarkEventListeners();
        await currentBookmarkPopup.show();

    } catch (error) {
        toastr.error(t`Failed to show bookmarks: ${error.message}`, t`Bookmarks`);
    }
}

function sortBookmarks(bookmarks, ascending = true) {
    bookmarks.sort((a, b) => {
        return ascending ? a.messageNum - b.messageNum : b.messageNum - a.messageNum;
    });
}

function setupBookmarkEventListeners() {
    if (!currentBookmarkPopup) return;

    const popupElement = currentBookmarkPopup.dlg;

    popupElement.addEventListener('click', (e) => {
        if (e.target.matches('#stmb-sort-toggle')) {
            e.preventDefault();
            sortAscending = !sortAscending;
            refreshBookmarkPopup();
            return;
        }

        if (e.target.matches('#stmb-create-bookmark') || e.target.closest('#stmb-create-bookmark')) {
            e.preventDefault();
            handleCreateBookmark();
            return;
        }

        if (e.target.classList.contains('edit-bookmark')) {
            e.stopPropagation();
            const index = parseInt(e.target.dataset.index);
            handleEditBookmark(index);
            return;
        }

        if (e.target.classList.contains('delete-bookmark')) {
            e.stopPropagation();
            const index = parseInt(e.target.dataset.index);
            handleDeleteBookmark(index);
            return;
        }

        const bookmarkContent = e.target.closest('.bookmark-content');
        if (bookmarkContent) {
            const messageNum = parseInt(bookmarkContent.dataset.message);
            handleGoToBookmark(messageNum);
        }
    });
}

async function refreshBookmarkPopup() {
    if (!currentBookmarkPopup || !currentBookmarkPopup.dlg.hasAttribute('open')) {
        return;
    }

    try {
        const loadResult = await loadBookmarks();
        if (!loadResult.success) {
            toastr.error(loadResult.error, t`Bookmarks`);
            return;
        }

        const bookmarks = loadResult.bookmarks;
        sortBookmarks(bookmarks, sortAscending);

        const bookmarksWithStatus = bookmarks.map(bookmark => ({
            ...bookmark,
            loadStatus: calculateLoadStatus(bookmark.messageNum)
        }));

        const templateData = {
            bookmarks: bookmarksWithStatus,
            maxBookmarks: MAX_BOOKMARKS,
            sortAscending: sortAscending
        };

        const newHtml = DOMPurify.sanitize(bookmarksTemplate(templateData));

        currentBookmarkPopup.content.innerHTML = newHtml;

        const requiredClasses = [
            'wide_dialogue_popup',
            'large_dialogue_popup',
            'vertical_scrolling_dialogue_popup'
        ];
        currentBookmarkPopup.dlg.classList.add(...requiredClasses);
        currentBookmarkPopup.content.style.overflowY = 'auto';

    } catch (error) {
        console.error('Bookmark refresh error:', error);
    }
}

function handleBookmarkPopupClose(popup) {
    currentBookmarkPopup = null;
}

async function handleCreateBookmark() {
    const loadResult = await loadBookmarks();
    if (!loadResult.success) {
        toastr.error(loadResult.error, t`Bookmarks`);
        return;
    }

    if (loadResult.bookmarks.length >= MAX_BOOKMARKS) {
        toastr.error(t`Maximum ${MAX_BOOKMARKS} bookmarks reached`, t`Bookmarks`);
        return;
    }

    const messageNumStr = prompt(t`Enter message number:`);
    if (!messageNumStr) return;

    const messageNum = parseInt(messageNumStr);
    if (isNaN(messageNum) || messageNum < 0) {
        toastr.error(t`Invalid message number`, t`Bookmarks`);
        return;
    }

    if (messageNum >= chat.length) {
        toastr.error(t`Message number does not exist`, t`Bookmarks`);
        return;
    }

    const title = prompt(t`Enter bookmark title:`);
    if (!title || !title.trim()) {
        toastr.error(t`Title is required`, t`Bookmarks`);
        return;
    }

    const result = await createBookmark(messageNum, title.trim());
    if (result.success) {
        refreshBookmarkPopup();
        toastr.success(t`Bookmark created`, t`Bookmarks`);
    } else {
        toastr.error(result.error, t`Bookmarks`);
    }
}

async function handleEditBookmark(index) {
    const loadResult = await loadBookmarks();
    if (!loadResult.success || !loadResult.bookmarks[index]) {
        toastr.error(t`Bookmark not found`, t`Bookmarks`);
        return;
    }

    const bookmark = loadResult.bookmarks[index];
    const newTitle = prompt(t`Enter new title:`, bookmark.title);
    if (!newTitle || !newTitle.trim()) return;

    const newMessageNumStr = prompt(t`Enter new message number:`, bookmark.messageNum.toString());
    const newMessageNum = parseInt(newMessageNumStr);

    if (isNaN(newMessageNum) || newMessageNum < 0) {
        toastr.error(t`Invalid message number`, t`Bookmarks`);
        return;
    }

    if (newMessageNum >= chat.length) {
        toastr.error(t`Message number does not exist`, t`Bookmarks`);
        return;
    }

    const result = await updateBookmark(bookmark.messageNum, bookmark.title, newMessageNum, newTitle.trim());
    if (result.success) {
        refreshBookmarkPopup();
        toastr.success(t`Bookmark updated`, t`Bookmarks`);
    } else {
        toastr.error(result.error, t`Bookmarks`);
    }
}

async function handleDeleteBookmark(index) {
    const loadResult = await loadBookmarks();
    if (!loadResult.success || !loadResult.bookmarks[index]) {
        toastr.error(t`Bookmark not found`, t`Bookmarks`);
        return;
    }

    const bookmark = loadResult.bookmarks[index];
    if (confirm(t`Delete bookmark "${bookmark.messageNum} - ${bookmark.title}"?`)) {
        const result = await deleteBookmark(bookmark.messageNum, bookmark.title);
        if (result.success) {
            refreshBookmarkPopup();
            toastr.success(t`Bookmark deleted`, t`Bookmarks`);
        } else {
            toastr.error(result.error, t`Bookmarks`);
        }
    }
}

async function handleGoToBookmark(messageNum) {
    if (messageNum >= chat.length) {
        toastr.error(t`Bookmark points to deleted message ${messageNum}`, t`Bookmarks`);
    } else {
        if (currentBookmarkPopup) {
            currentBookmarkPopup.completeCancelled();
        }

        try {
            await navigateToBookmarkAsync(messageNum);
        } catch (error) {
            executeSlashCommands(`/chat-jump ${messageNum}`);
            toastr.info(t`Jumped to message ${messageNum}`, t`Bookmarks`);
        }
    }
}

function handleBookmarkSetCommand(namedArgs, unnamedArgs) {
    const args = String(unnamedArgs || '').trim().split(/\s+/);

    if (args.length < 2) {
        toastr.error(t`Usage: /bookmarkset <message_number> <title>`, t`Bookmarks`);
        return '';
    }

    const messageNum = parseInt(args[0]);
    if (isNaN(messageNum) || messageNum < 0) {
        toastr.error(t`Invalid message number`, t`Bookmarks`);
        return '';
    }

    if (messageNum >= chat.length) {
        toastr.error(t`Message number does not exist`, t`Bookmarks`);
        return '';
    }

    if (chat.length === 0) {
        toastr.error(t`No messages available to bookmark`, t`Bookmarks`);
        return '';
    }

    const title = args.slice(1).join(' ');
    if (!title) {
        toastr.error(t`Title is required`, t`Bookmarks`);
        return '';
    }

    createBookmark(messageNum, title).then(result => {
        if (result.success) {
            toastr.success(t`Bookmark "${messageNum} - ${title}" created`, t`Bookmarks`);
        } else {
            toastr.error(result.error, t`Bookmarks`);
        }
    }).catch(error => {
        toastr.error(t`Failed to create bookmark: ${error.message}`, t`Bookmarks`);
    });

    return '';
}

function handleBookmarkListCommand(namedArgs, unnamedArgs) {
    showBookmarksPopup();
    return '';
}

async function handleBookmarkGoCommand(namedArgs, unnamedArgs) {
    const arg = String(unnamedArgs || '').trim();

    if (!arg) {
        toastr.error(t`Usage: /bookmarkgo <title_or_message_number>`, t`Bookmarks`);
        return '';
    }

    try {
        const loadResult = await loadBookmarks();
        if (!loadResult.success) {
            toastr.error(loadResult.error, t`Bookmarks`);
            return '';
        }

        const bookmarks = loadResult.bookmarks;
        if (bookmarks.length === 0) {
            toastr.error(t`No bookmarks found`, t`Bookmarks`);
            return '';
        }

        let targetBookmark = null;

        const messageNum = parseInt(arg);
        if (!isNaN(messageNum)) {
            targetBookmark = bookmarks.find(b => b.messageNum === messageNum);
        }

        if (!targetBookmark) {
            targetBookmark = bookmarks.find(b => b.title.toLowerCase().includes(arg.toLowerCase()));
        }

        if (!targetBookmark) {
            toastr.error(t`Bookmark not found: ${arg}`, t`Bookmarks`);
            return '';
        }

        if (targetBookmark.messageNum >= chat.length) {
            toastr.error(t`Bookmark points to deleted message ${targetBookmark.messageNum}`, t`Bookmarks`);
        } else {
            try {
                await navigateToBookmarkAsync(targetBookmark.messageNum);
                toastr.success(t`Jumped to bookmark: ${targetBookmark.messageNum} - ${targetBookmark.title}`, t`Bookmarks`);
            } catch (error) {
                executeSlashCommands(`/chat-jump ${targetBookmark.messageNum}`);
                toastr.info(t`Jumped to bookmark: ${targetBookmark.messageNum} - ${targetBookmark.title}`, t`Bookmarks`);
            }
        }

    } catch (error) {
        toastr.error(t`Failed to go to bookmark: ${error.message}`, t`Bookmarks`);
    }

    return '';
}

async function handleBookmarkImportCommand(namedArgs, unnamedArgs) {
    const jsonString = String(unnamedArgs || '').trim();

    if (!jsonString) {
        toastr.error(t`Usage: /bookmark-import [{"messageNum":5,"title":"Title"}]`, t`Bookmarks`);
        return '';
    }

    try {
        const importedBookmarks = JSON.parse(jsonString);

        if (!Array.isArray(importedBookmarks)) {
            toastr.error(t`Must be an array of bookmarks`, t`Bookmarks`);
            return '';
        }

        chat_metadata.bookmarks = importedBookmarks;
        saveMetadataDebounced();

        toastr.success(t`Imported ${importedBookmarks.length} bookmarks`, t`Bookmarks`);

    } catch (error) {
        toastr.error(t`Invalid JSON format`, t`Bookmarks`);
    }

    return '';
}

SlashCommandParser.addCommandObject(SlashCommand.fromProps({
    name: 'bookmarkset',
    callback: handleBookmarkSetCommand,
    helpString: t`Create a bookmark for a specific message`,
    unnamedArgumentList: [
        SlashCommandArgument.fromProps({
            description: t`message number and title`,
            typeList: [ARGUMENT_TYPE.STRING],
            isRequired: true,
        }),
    ],
}));

SlashCommandParser.addCommandObject(SlashCommand.fromProps({
    name: 'bookmarklist',
    callback: handleBookmarkListCommand,
    helpString: t`Show bookmarks management popup`,
}));

SlashCommandParser.addCommandObject(SlashCommand.fromProps({
    name: 'bookmarkgo',
    callback: handleBookmarkGoCommand,
    helpString: t`Jump to a bookmark by title or message number`,
    unnamedArgumentList: [
        SlashCommandArgument.fromProps({
            description: t`bookmark title or message number`,
            typeList: [ARGUMENT_TYPE.STRING],
            isRequired: true,
        }),
    ],
}));

SlashCommandParser.addCommandObject(SlashCommand.fromProps({
    name: 'bookmark-import',
    callback: handleBookmarkImportCommand,
    helpString: t`Import bookmarks from JSON array`,
    unnamedArgumentList: [
        SlashCommandArgument.fromProps({
            description: t`JSON array of bookmarks`,
            typeList: [ARGUMENT_TYPE.STRING],
            isRequired: true,
        }),
    ],
}));

// Add bookmark button to extensions menu
const menuItem = document.createElement('div');
menuItem.id = 'bookmarks-menu-item-container';
menuItem.className = 'extension_container interactable';
menuItem.tabIndex = 0;

menuItem.innerHTML = `
    <div id="bookmarks-menu-item" class="list-group-item flex-container flexGap5 interactable" tabindex="0">
        <div class="fa-fw fa-solid fa-book-bookmark extensionsMenuExtensionButton"></div>
        <span>${t`Bookmarks`}</span>
    </div>
`;

const extensionsMenu = document.getElementById('extensionsMenu');
if (extensionsMenu) {
    extensionsMenu.appendChild(menuItem);
}

// Add click handler
document.addEventListener('click', function(e) {
    const messageBookmarkButton = e.target.closest(`.${MESSAGE_BOOKMARK_BUTTON_CLASS}`);
    if (messageBookmarkButton) {
        e.preventDefault();
        e.stopPropagation();

        const messageElement = messageBookmarkButton.closest('.mes');
        const messageNum = parseInt(messageElement?.getAttribute('mesid'));
        handleCreateBookmarkForMessage(messageNum);
        return;
    }

    if (e.target.closest('#bookmarks-menu-item')) {
        showBookmarksPopup();
    }
});

eventSource.on(event_types.CHAT_CHANGED, () => setTimeout(() => addBookmarkMessageActions(), 0));
eventSource.on(event_types.MORE_MESSAGES_LOADED, () => addBookmarkMessageActions());
eventSource.on(event_types.MESSAGE_UPDATED, (messageId) => addBookmarkMessageActions(messageId));
eventSource.makeLast(event_types.USER_MESSAGE_RENDERED, (messageId) => addBookmarkMessageActions(messageId));
eventSource.makeLast(event_types.CHARACTER_MESSAGE_RENDERED, (messageId) => addBookmarkMessageActions(messageId));

addBookmarkMessageActions();

console.log('Bookmarks extension loaded');
