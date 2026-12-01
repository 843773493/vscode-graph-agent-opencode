#define WIN32_LEAN_AND_MEAN
#define _UNICODE
#define COBJMACROS

#include <conio.h>
#include <stdio.h>
#include <stdlib.h>
#include <wchar.h>
#include <windows.h>
#include <exdisp.h>
#include <shlobj.h>
#include <shldisp.h>
#include <shlguid.h>
#include <servprov.h>

static BOOL append_text(
    wchar_t *buffer,
    size_t capacity,
    size_t *length,
    const wchar_t *text
) {
    size_t text_length = wcslen(text);
    if (*length + text_length + 1 > capacity) {
        return FALSE;
    }
    wmemcpy(buffer + *length, text, text_length);
    *length += text_length;
    buffer[*length] = L'\0';
    return TRUE;
}

static BOOL append_repeated(
    wchar_t *buffer,
    size_t capacity,
    size_t *length,
    wchar_t character,
    size_t count
) {
    if (*length + count + 1 > capacity) {
        return FALSE;
    }
    for (size_t index = 0; index < count; index += 1) {
        buffer[*length] = character;
        *length += 1;
    }
    buffer[*length] = L'\0';
    return TRUE;
}

/* 按 Windows 命令行解析规则转义用户参数，避免参数中的空格或引号被截断。 */
static BOOL append_quoted_argument(
    wchar_t *buffer,
    size_t capacity,
    size_t *length,
    const wchar_t *argument
) {
    size_t backslashes = 0;
    if (!append_text(buffer, capacity, length, L"\"")) {
        return FALSE;
    }
    for (const wchar_t *cursor = argument;; cursor += 1) {
        if (*cursor == L'\\') {
            backslashes += 1;
            continue;
        }
        if (*cursor == L'\"') {
            if (!append_repeated(buffer, capacity, length, L'\\', backslashes * 2 + 1) ||
                !append_text(buffer, capacity, length, L"\"")) {
                return FALSE;
            }
            backslashes = 0;
            continue;
        }
        if (*cursor == L'\0') {
            if (!append_repeated(buffer, capacity, length, L'\\', backslashes * 2)) {
                return FALSE;
            }
            break;
        }
        if (!append_repeated(buffer, capacity, length, L'\\', backslashes) ||
            !append_repeated(buffer, capacity, length, *cursor, 1)) {
            return FALSE;
        }
        backslashes = 0;
    }
    return append_text(buffer, capacity, length, L"\"");
}

static BOOL join_path(
    wchar_t *output,
    size_t capacity,
    const wchar_t *directory,
    const wchar_t *relative_path
) {
    int written = _snwprintf_s(
        output,
        capacity,
        _TRUNCATE,
        L"%ls\\%ls",
        directory,
        relative_path
    );
    return written >= 0;
}

static void pause_after_error(void) {
    if (GetConsoleWindow() != NULL && _wgetenv(L"BOXTEAM_NO_PAUSE") == NULL) {
        fputws(L"Press Enter to exit...", stderr);
        fflush(stderr);
        _getwch();
        fputws(L"\n", stderr);
    }
}

static int fail_with_message(const wchar_t *message) {
    fwprintf(stderr, L"BoxTeam launcher failed: %ls\n", message);
    pause_after_error();
    return 1;
}

/* 安装器通过交互桌面的 Shell 启动应用，不继承安装器的管理员令牌。 */
static int launch_from_desktop_shell(const wchar_t *executable) {
    IShellWindows *windows = NULL;
    IDispatch *desktop = NULL, *background = NULL, *application = NULL;
    IServiceProvider *provider = NULL;
    IShellBrowser *browser = NULL;
    IShellView *view = NULL;
    IShellFolderViewDual *folder = NULL;
    IShellDispatch2 *shell = NULL;
    VARIANT location, empty;
    VariantInit(&location);
    VariantInit(&empty);
    location.vt = VT_I4;
    location.lVal = CSIDL_DESKTOP;
    long window = 0;
    BSTR file = NULL;
    HRESULT status = CoInitializeEx(NULL, COINIT_APARTMENTTHREADED);
    if (FAILED(status)) return fail_with_message(L"cannot initialize the desktop Shell");
#define SHELL_CHECK(expression) do { status = (expression); if (FAILED(status)) goto done; } while (0)
    SHELL_CHECK(CoCreateInstance(&CLSID_ShellWindows, NULL, CLSCTX_LOCAL_SERVER,
        &IID_IShellWindows, (void **)&windows));
    SHELL_CHECK(IShellWindows_FindWindowSW(windows, &location, &empty, SWC_DESKTOP,
        &window, SWFO_NEEDDISPATCH, &desktop));
    if (desktop == NULL) { status = E_FAIL; goto done; }
    SHELL_CHECK(IDispatch_QueryInterface(desktop, &IID_IServiceProvider, (void **)&provider));
    SHELL_CHECK(IServiceProvider_QueryService(provider, &SID_STopLevelBrowser,
        &IID_IShellBrowser, (void **)&browser));
    SHELL_CHECK(IShellBrowser_QueryActiveShellView(browser, &view));
    SHELL_CHECK(IShellView_GetItemObject(view, SVGIO_BACKGROUND, &IID_IDispatch, (void **)&background));
    SHELL_CHECK(IDispatch_QueryInterface(background, &IID_IShellFolderViewDual, (void **)&folder));
    SHELL_CHECK(IShellFolderViewDual_get_Application(folder, &application));
    SHELL_CHECK(IDispatch_QueryInterface(application, &IID_IShellDispatch2, (void **)&shell));
    file = SysAllocString(executable);
    if (file == NULL) { status = E_OUTOFMEMORY; goto done; }
    SHELL_CHECK(IShellDispatch2_ShellExecute(shell, file, empty, empty, empty, empty));
done:
    SysFreeString(file);
    if (shell) IShellDispatch2_Release(shell);
    if (application) IDispatch_Release(application);
    if (folder) IShellFolderViewDual_Release(folder);
    if (background) IDispatch_Release(background);
    if (view) IShellView_Release(view);
    if (browser) IShellBrowser_Release(browser);
    if (provider) IServiceProvider_Release(provider);
    if (desktop) IDispatch_Release(desktop);
    if (windows) IShellWindows_Release(windows);
    CoUninitialize();
#undef SHELL_CHECK
    if (FAILED(status)) {
        wchar_t message[128];
        _snwprintf_s(message, _countof(message), _TRUNCATE,
            L"desktop Shell launch failed (HRESULT 0x%08lx)", (unsigned long)status);
        return fail_with_message(message);
    }
    return 0;
}

int wmain(int argument_count, wchar_t **arguments) {
    wchar_t module_path[32768];
    DWORD module_length = GetModuleFileNameW(NULL, module_path, _countof(module_path));
    if (module_length == 0 || module_length >= _countof(module_path)) {
        return fail_with_message(L"cannot resolve the launcher path");
    }
    if (argument_count == 2 && wcscmp(arguments[1], L"--installer-launch") == 0) {
        return launch_from_desktop_shell(module_path);
    }
    wchar_t *last_separator = wcsrchr(module_path, L'\\');
    if (last_separator == NULL) {
        return fail_with_message(L"cannot resolve the launcher directory");
    }
    wchar_t executable_name[256];
    wcsncpy_s(executable_name, _countof(executable_name), last_separator + 1, _TRUNCATE);
    *last_separator = L'\0';

    wchar_t manifest_path[32768];
    wchar_t node_path[32768];
    wchar_t launcher_path[32768];
    if (!join_path(manifest_path, _countof(manifest_path), module_path, L"runtime\\runtime-manifest.json") ||
        !join_path(node_path, _countof(node_path), module_path, L"runtime\\node\\node.exe") ||
        !join_path(launcher_path, _countof(launcher_path), module_path, L"launcher\\bin\\boxteam.mjs")) {
        return fail_with_message(L"the installed path is too long");
    }
    if (!SetEnvironmentVariableW(L"BOXTEAM_RUNTIME_MANIFEST", manifest_path)) {
        return fail_with_message(L"cannot set BOXTEAM_RUNTIME_MANIFEST");
    }
    if (!SetCurrentDirectoryW(module_path)) {
        return fail_with_message(L"cannot set the installed directory as the working directory");
    }

    wchar_t command_line[32768] = L"";
    size_t command_length = 0;
    if (!append_quoted_argument(command_line, _countof(command_line), &command_length, node_path) ||
        !append_text(command_line, _countof(command_line), &command_length, L" ") ||
        !append_quoted_argument(command_line, _countof(command_line), &command_length, launcher_path)) {
        return fail_with_message(L"the command line is too long");
    }
    if (wcsstr(executable_name, L"Doctor") != NULL &&
        !append_text(command_line, _countof(command_line), &command_length, L" doctor")) {
        return fail_with_message(L"the command line is too long");
    }
    for (int index = 1; index < argument_count; index += 1) {
        if (!append_text(command_line, _countof(command_line), &command_length, L" ") ||
            !append_quoted_argument(command_line, _countof(command_line), &command_length, arguments[index])) {
            return fail_with_message(L"the command line is too long");
        }
    }

    STARTUPINFOW startup_info;
    PROCESS_INFORMATION process_info;
    ZeroMemory(&startup_info, sizeof(startup_info));
    ZeroMemory(&process_info, sizeof(process_info));
    startup_info.cb = sizeof(startup_info);
    startup_info.dwFlags = STARTF_USESTDHANDLES;
    startup_info.hStdInput = GetStdHandle(STD_INPUT_HANDLE);
    startup_info.hStdOutput = GetStdHandle(STD_OUTPUT_HANDLE);
    startup_info.hStdError = GetStdHandle(STD_ERROR_HANDLE);
    if (!CreateProcessW(
        node_path,
        command_line,
        NULL,
        NULL,
        TRUE,
        CREATE_UNICODE_ENVIRONMENT,
        NULL,
        module_path,
        &startup_info,
        &process_info
    )) {
        wchar_t error_message[256];
        _snwprintf_s(
            error_message,
            _countof(error_message),
            _TRUNCATE,
            L"cannot start the bundled Node runtime (Windows error %lu)",
            GetLastError()
        );
        return fail_with_message(error_message);
    }

    CloseHandle(process_info.hThread);
    WaitForSingleObject(process_info.hProcess, INFINITE);
    DWORD exit_code = 1;
    GetExitCodeProcess(process_info.hProcess, &exit_code);
    CloseHandle(process_info.hProcess);
    if (exit_code != 0) {
        wchar_t error_message[256];
        _snwprintf_s(
            error_message,
            _countof(error_message),
            _TRUNCATE,
            L"BoxTeam exited with code %lu",
            exit_code
        );
        return fail_with_message(error_message);
    }
    return 0;
}
