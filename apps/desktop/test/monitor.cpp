// Plugs a monitor that does not exist into this computer, on the left of the main one and lower. It says where,
// and stays for as long as its input is open. The driver has to be there before: see monitor.ps1.
#include <windows.h>
#include <shellscalingapi.h>
#include <swdevice.h>
#include <cstdio>

static void fail(const char *why, long code) {
  printf("failed %s 0x%lx\n", why, code);
  exit(1);
}

struct Answer {
  HRESULT result;
  HANDLE given;
};
static void CALLBACK created(HSWDEVICE, HRESULT result, void *place, PCWSTR) {
  auto answer = static_cast<Answer *>(place);
  answer->result = result;
  SetEvent(answer->given);
}

/// The name of the monitor that is not the main one, once Windows shows part of the desktop in it.
static bool other(wchar_t (&name)[32]) {
  DISPLAY_DEVICEW device = {sizeof(device)};
  for (DWORD i = 0; EnumDisplayDevicesW(nullptr, i, &device, 0); i++) {
    if ((device.StateFlags & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP) && !(device.StateFlags & DISPLAY_DEVICE_PRIMARY_DEVICE)) {
      wcscpy_s(name, device.DeviceName);
      return true;
    }
  }
  return false;
}

int main() {
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
  Answer answer = {S_OK, CreateEventW(nullptr, TRUE, FALSE, nullptr)};
  SW_DEVICE_CREATE_INFO about = {sizeof(about)};
  about.pszInstanceId = L"LumeTestMonitor";
  about.pszzHardwareIds = L"IddSampleDriver\0";
  about.pszzCompatibleIds = L"IddSampleDriver\0";
  about.pszDeviceDescription = L"Lume test monitor";
  about.CapabilityFlags = SWDeviceCapabilitiesRemovable | SWDeviceCapabilitiesSilentInstall | SWDeviceCapabilitiesDriverRequired;
  HSWDEVICE cable;
  HRESULT result = SwDeviceCreate(L"LumeTestMonitor", L"HTREE\\ROOT\\0", &about, 0, nullptr, created, &answer, &cable);
  if (FAILED(result)) fail("plugging it", result);
  if (WaitForSingleObject(answer.given, 30'000)) fail("nobody answers", 0);
  if (FAILED(answer.result)) fail("its driver", answer.result);

  wchar_t name[32];
  for (int turn = 0; !other(name); turn++) {
    if (turn == 100) fail("Windows does not use it", 0);
    // Windows may prefer to show the same in both.
    if (turn % 20 == 19) SetDisplayConfig(0, nullptr, 0, nullptr, SDC_APPLY | SDC_TOPOLOGY_EXTEND);
    Sleep(200);
  }
  // At first Windows does not know its sizes.
  DEVMODEW mode = {};
  mode.dmSize = sizeof(mode);
  long placed = DISP_CHANGE_FAILED;
  for (int turn = 0; turn < 50 && placed; turn++) {
    Sleep(200);
    mode.dmFields = DM_POSITION | DM_PELSWIDTH | DM_PELSHEIGHT;
    mode.dmPelsWidth = 1920;
    mode.dmPelsHeight = 1080;
    mode.dmPosition = {-1920, 120};
    placed = ChangeDisplaySettingsExW(name, &mode, nullptr, CDS_UPDATEREGISTRY | CDS_NORESET, nullptr);
  }
  if (placed) {
    for (DWORD i = 0; EnumDisplaySettingsW(name, i, &mode); i++) {
      fprintf(stderr, "%ls %lux%lu %lu\n", name, mode.dmPelsWidth, mode.dmPelsHeight, mode.dmDisplayFrequency);
    }
    fail("its size", placed);
  }
  placed = ChangeDisplaySettingsExW(nullptr, nullptr, nullptr, 0, nullptr);
  if (placed) fail("its place", placed);
  Sleep(2'000);

  if (!EnumDisplaySettingsW(name, ENUM_CURRENT_SETTINGS, &mode)) fail("where it is", GetLastError());
  POINT inside = {mode.dmPosition.x + 1, mode.dmPosition.y + 1};
  UINT across = 0, down = 0;
  GetDpiForMonitor(MonitorFromPoint(inside, MONITOR_DEFAULTTONULL), MDT_EFFECTIVE_DPI, &across, &down);
  printf("ready %ld %ld %lu %lu %u\n", mode.dmPosition.x, mode.dmPosition.y, mode.dmPelsWidth, mode.dmPelsHeight, across);
  fflush(stdout);
  while (getchar() != EOF) {
  }
  SwDeviceClose(cable);
  return 0;
}
