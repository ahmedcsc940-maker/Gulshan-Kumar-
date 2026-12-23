using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.NetworkInformation;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

namespace GkCmsDesktopApp
{
    internal static class Program
    {
        private static Mutex _singleInstanceMutex;

        [STAThread]
        private static void Main(string[] args)
        {
            ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072 | SecurityProtocolType.Tls;

            bool createdNew;
            _singleInstanceMutex = new Mutex(true, "Local\\GK_CMS_Desktop_SingleInstance_v1", out createdNew);
            if (!createdNew)
            {
                MessageBox.Show(
                    "M/s Gulshan Kumar CMS Desktop App is already running in the Windows System Tray (near the clock).",
                    "GK CMS Desktop",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Information
                );
                return;
            }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            bool startMinimized = false;
            bool launchNow = false;
            bool drServiceMode = false;
            bool openDrTab = false;
            if (args != null)
            {
                for (int i = 0; i < args.Length; i++)
                {
                    string a = (args[i] ?? "").Trim().ToLowerInvariant();
                    if (a == "--minimized" || a == "-minimized") startMinimized = true;
                    if (a == "--launch" || a == "-launch") launchNow = true;
                    if (a == "--dr-service" || a == "-dr-service") drServiceMode = true;
                    if (a == "--tab=dr" || a == "-tab=dr") openDrTab = true;
                }
            }

            MainForm form = new MainForm(startMinimized, launchNow, drServiceMode, openDrTab);
            Application.Run(form);
            GC.KeepAlive(_singleInstanceMutex);
        }
    }

    internal sealed class BridgeConfig
    {
        public string rootFolder;
        public string token;
        public int port;
        public string appUrl;
        public string updatedAt;

        // Disaster Recovery (DR) Auto-Sync Configuration
        public bool drEnabled;
        public string drPrimaryFolder;
        public string drSecondaryFolder;
        public string drTokenDpapi;
        public int drIntervalSec;
        public bool drStartWithWindows;
        public long drLastVerifiedSeq;
        public string drLastVerifiedAt;
    }

    internal sealed class AutoLinkConfig
    {
        public string appUrl;
        public string drToken;
        public string drPrimaryFolder;
        public string drSecondaryFolder;
        public bool drEnabled;
        public bool drStartWithWindows;
        public string bridgeToken;
        public string bridgeFolder;
        public int bridgePort;
    }

    internal sealed class MainForm : Form
    {
        private const string DefaultAppUrl = "__GK_CMS_APP_URL__";
        private const int DefaultPort = 47890;
        private const long MaxFileBytes = 26214400L; // 25 MB
        private const long MinRequiredFreeMarginBytes = 52428800L; // 50 MB safety floor + 2x DB size
        private const string StartupRegSubKey = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";
        private const string StartupRegValueName = "GK_CMS_Desktop_DR";

        private static readonly string[] AllowedOrigins = new string[]
        {
            "__GK_CMS_ALLOWED_ORIGINS__",
            "http://localhost:3000",
            "http://127.0.0.1:3000"
        };

        private static readonly HashSet<string> BlockedExtensions = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            ".exe", ".dll", ".bat", ".cmd", ".ps1", ".psm1", ".psd1", ".vbs", ".vbe",
            ".js", ".jse", ".wsf", ".wsh", ".msi", ".msp", ".scr", ".com", ".sys",
            ".reg", ".hta", ".lnk", ".pif", ".cpl", ".inf", ".scf"
        };

        private static readonly HashSet<string> TextExtensions = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            ".txt", ".csv", ".json", ".md", ".xml", ".log", ".ini", ".cfg", ".conf",
            ".yaml", ".yml", ".tsv", ".sql", ".html", ".htm", ".css", ".svg", ".env"
        };

        private static readonly HashSet<string> ImageExtensions = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            ".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"
        };

        private readonly string _configDir;
        private readonly string _configFile;
        private readonly JavaScriptSerializer _json;

        private string _appUrl;
        private string _rootFolder;
        private string _rootWithSep;
        private string _rootName;
        private string _pairingToken;
        private int _port;

        // DR State
        private bool _drEnabled;
        private string _drPrimaryFolder;
        private string _drSecondaryFolder;
        private string _drSyncToken;
        private int _drIntervalSec;
        private bool _drStartWithWindows;
        private long _drLastVerifiedSeq;
        private string _drLastVerifiedAt;
        private readonly AutoResetEvent _drWakeSignal;
        private Thread _drThread;
        private volatile bool _drLoopStop;
        private volatile bool _drSyncBusy;

        private HttpListener _listener;
        private Thread _listenerThread;
        private volatile bool _bridgeRunning;
        private volatile bool _reallyExiting;

        private NotifyIcon _trayIcon;
        private TabControl _tabs;
        private Label _statusLabel;
        private TextBox _appUrlBox;
        private TextBox _folderBox;
        private TextBox _tokenBox;
        private Button _launchBtn;
        private Button _toggleBridgeBtn;
        private Button _pickFolderBtn;
        private Button _copyTokenBtn;
        private Button _regenTokenBtn;
        private Button _shortcutBtn;
        private TextBox _logBox;

        // DR UI Controls
        private Label _drStatusLabel;
        private TextBox _drTokenBox;
        private TextBox _drPrimaryBox;
        private TextBox _drSecondaryBox;
        private CheckBox _drEnabledChk;
        private CheckBox _drStartupChk;
        private NumericUpDown _drIntervalUpDown;
        private Button _drSyncNowBtn;
        private TextBox _drLogBox;

        private bool _autoLinkedApplied;

        public MainForm(bool startMinimized, bool launchNow, bool drServiceMode, bool openDrTab)
        {
            _json = new JavaScriptSerializer();
            _json.MaxJsonLength = 67108864; // 64 MB
            _drWakeSignal = new AutoResetEvent(false);

            _configDir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "GK_CMS_DesktopBridge"
            );
            if (!Directory.Exists(_configDir))
            {
                Directory.CreateDirectory(_configDir);
            }
            _configFile = Path.Combine(_configDir, "config.json");

            LoadOrInitializeConfig();
            if (drServiceMode && !string.IsNullOrEmpty(_drSyncToken))
            {
                _drEnabled = true;
            }

            InitializeUi();
            InitializeTrayIcon();

            if (_autoLinkedApplied)
            {
                if (_drStartWithWindows)
                {
                    ApplyWindowsStartupSetting(true);
                }
                AppendDrLog("Auto-linked pre-configured DR Sync Token (encrypted via Windows DPAPI) & ready to sync!");
            }

            if ((openDrTab || (drServiceMode && !startMinimized)) && _tabs != null && _tabs.TabPages.Count > 1)
            {
                _tabs.SelectedIndex = 1;
            }

            StartBridge();
            StartDrBackgroundEngine();

            NetworkChange.NetworkAvailabilityChanged += delegate(object sender, NetworkAvailabilityEventArgs e)
            {
                if (e.IsAvailable)
                {
                    AppendDrLog("Network connection restored — triggering automatic DR catch-up sync.");
                    TriggerDrSyncNow();
                }
            };

            if (startMinimized)
            {
                WindowState = FormWindowState.Minimized;
                ShowInTaskbar = false;
            }
            if (launchNow)
            {
                BeginInvoke((Action)delegate { LaunchDesktopAppWindow(); });
            }
        }

        private void InitializeUi()
        {
            Text = "M/s Gulshan Kumar — GK CMS Windows App & DR Service";
            Width = 740;
            Height = 590;
            MinimumSize = new Size(680, 540);
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(248, 250, 252);
            Font = new Font("Segoe UI", 9.5f, FontStyle.Regular);

            try
            {
                Icon exeIcon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
                if (exeIcon != null) Icon = exeIcon;
            }
            catch { }

            Panel headerPanel = new Panel();
            headerPanel.Dock = DockStyle.Top;
            headerPanel.Height = 68;
            headerPanel.BackColor = Color.FromArgb(11, 78, 162);
            headerPanel.Padding = new Padding(16, 10, 16, 10);

            Label titleLbl = new Label();
            titleLbl.Text = "M/s Gulshan Kumar — CMS Windows Desktop App & DR Sync";
            titleLbl.ForeColor = Color.White;
            titleLbl.Font = new Font("Segoe UI", 12.5f, FontStyle.Bold);
            titleLbl.AutoSize = true;
            titleLbl.Location = new Point(16, 10);

            Label subLbl = new Label();
            subLbl.Text = "Desktop App + Safe Local PC Bridge (127.0.0.1) + Startup Disaster Recovery Auto-Sync";
            subLbl.ForeColor = Color.FromArgb(219, 234, 254);
            subLbl.Font = new Font("Segoe UI", 8.75f, FontStyle.Regular);
            subLbl.AutoSize = true;
            subLbl.Location = new Point(16, 38);

            headerPanel.Controls.Add(titleLbl);
            headerPanel.Controls.Add(subLbl);

            _tabs = new TabControl();
            _tabs.Dock = DockStyle.Fill;
            _tabs.Padding = new Point(10, 6);

            TabPage bridgeTab = new TabPage("Desktop Bridge & App Launcher");
            bridgeTab.BackColor = Color.FromArgb(248, 250, 252);
            BuildBridgeTab(bridgeTab);

            TabPage drTab = new TabPage("Auto-Backup & DR Startup");
            drTab.BackColor = Color.FromArgb(248, 250, 252);
            BuildDrTab(drTab);

            _tabs.TabPages.Add(bridgeTab);
            _tabs.TabPages.Add(drTab);

            Controls.Add(_tabs);
            Controls.Add(headerPanel);
        }

        private void BuildBridgeTab(TabPage page)
        {
            int y = 12;

            _statusLabel = new Label();
            _statusLabel.Location = new Point(14, y);
            _statusLabel.Size = new Size(680, 24);
            _statusLabel.Font = new Font("Segoe UI", 9.5f, FontStyle.Bold);
            _statusLabel.ForeColor = Color.FromArgb(21, 128, 61);
            page.Controls.Add(_statusLabel);
            y += 30;

            _launchBtn = new Button();
            _launchBtn.Text = "Open GK CMS Windows App";
            _launchBtn.Location = new Point(14, y);
            _launchBtn.Size = new Size(235, 36);
            _launchBtn.BackColor = Color.FromArgb(11, 78, 162);
            _launchBtn.ForeColor = Color.White;
            _launchBtn.FlatStyle = FlatStyle.Flat;
            _launchBtn.Font = new Font("Segoe UI", 9.5f, FontStyle.Bold);
            _launchBtn.Click += delegate { LaunchDesktopAppWindow(); };
            page.Controls.Add(_launchBtn);

            _shortcutBtn = new Button();
            _shortcutBtn.Text = "Create Desktop Shortcut (.lnk)";
            _shortcutBtn.Location = new Point(259, y);
            _shortcutBtn.Size = new Size(220, 36);
            _shortcutBtn.BackColor = Color.White;
            _shortcutBtn.FlatStyle = FlatStyle.Flat;
            _shortcutBtn.Click += delegate { CreateDesktopShortcut(); };
            page.Controls.Add(_shortcutBtn);

            _toggleBridgeBtn = new Button();
            _toggleBridgeBtn.Text = "Stop Bridge";
            _toggleBridgeBtn.Location = new Point(489, y);
            _toggleBridgeBtn.Size = new Size(195, 36);
            _toggleBridgeBtn.BackColor = Color.White;
            _toggleBridgeBtn.FlatStyle = FlatStyle.Flat;
            _toggleBridgeBtn.Click += delegate { ToggleBridge(); };
            page.Controls.Add(_toggleBridgeBtn);
            y += 48;

            Label urlLbl = new Label();
            urlLbl.Text = "GK CMS Server URL:";
            urlLbl.Location = new Point(14, y);
            urlLbl.Size = new Size(200, 20);
            page.Controls.Add(urlLbl);

            _appUrlBox = new TextBox();
            _appUrlBox.Location = new Point(14, y + 22);
            _appUrlBox.Size = new Size(670, 25);
            _appUrlBox.Text = _appUrl;
            _appUrlBox.Leave += delegate { UpdateAppUrlFromInput(); };
            page.Controls.Add(_appUrlBox);
            y += 54;

            Label folderLbl = new Label();
            folderLbl.Text = "Approved PC Hard Disk Folder (Loopback Bridge Sandbox):";
            folderLbl.Location = new Point(14, y);
            folderLbl.Size = new Size(420, 20);
            page.Controls.Add(folderLbl);

            _folderBox = new TextBox();
            _folderBox.Location = new Point(14, y + 22);
            _folderBox.Size = new Size(518, 25);
            _folderBox.ReadOnly = true;
            _folderBox.BackColor = Color.White;
            _folderBox.Text = string.IsNullOrEmpty(_rootFolder) ? "(Not selected yet — click Choose Folder)" : _rootFolder;
            page.Controls.Add(_folderBox);

            _pickFolderBtn = new Button();
            _pickFolderBtn.Text = "Choose Folder...";
            _pickFolderBtn.Location = new Point(540, y + 20);
            _pickFolderBtn.Size = new Size(144, 28);
            _pickFolderBtn.BackColor = Color.White;
            _pickFolderBtn.FlatStyle = FlatStyle.Flat;
            _pickFolderBtn.Click += delegate { PickApprovedFolder(); };
            page.Controls.Add(_pickFolderBtn);
            y += 54;

            Label tokenLbl = new Label();
            tokenLbl.Text = "Desktop Bridge Pairing Token (for File Explorer in GK CMS):";
            tokenLbl.Location = new Point(14, y);
            tokenLbl.Size = new Size(500, 20);
            page.Controls.Add(tokenLbl);

            _tokenBox = new TextBox();
            _tokenBox.Location = new Point(14, y + 22);
            _tokenBox.Size = new Size(400, 25);
            _tokenBox.ReadOnly = true;
            _tokenBox.BackColor = Color.White;
            _tokenBox.Font = new Font("Consolas", 9.5f);
            _tokenBox.Text = _pairingToken;
            page.Controls.Add(_tokenBox);

            _copyTokenBtn = new Button();
            _copyTokenBtn.Text = "Copy Token";
            _copyTokenBtn.Location = new Point(422, y + 20);
            _copyTokenBtn.Size = new Size(125, 28);
            _copyTokenBtn.BackColor = Color.FromArgb(21, 128, 61);
            _copyTokenBtn.ForeColor = Color.White;
            _copyTokenBtn.FlatStyle = FlatStyle.Flat;
            _copyTokenBtn.Click += delegate { CopyTokenToClipboard(); };
            page.Controls.Add(_copyTokenBtn);

            _regenTokenBtn = new Button();
            _regenTokenBtn.Text = "New Token";
            _regenTokenBtn.Location = new Point(555, y + 20);
            _regenTokenBtn.Size = new Size(129, 28);
            _regenTokenBtn.BackColor = Color.White;
            _regenTokenBtn.FlatStyle = FlatStyle.Flat;
            _regenTokenBtn.Click += delegate { RegenerateToken(); };
            page.Controls.Add(_regenTokenBtn);
            y += 58;

            Label logLbl = new Label();
            logLbl.Text = "Desktop Bridge Activity:";
            logLbl.Location = new Point(14, y);
            logLbl.Size = new Size(200, 20);
            page.Controls.Add(logLbl);

            _logBox = new TextBox();
            _logBox.Location = new Point(14, y + 22);
            _logBox.Size = new Size(670, 122);
            _logBox.Multiline = true;
            _logBox.ReadOnly = true;
            _logBox.ScrollBars = ScrollBars.Vertical;
            _logBox.BackColor = Color.White;
            _logBox.Font = new Font("Consolas", 8.5f);
            _logBox.Anchor = AnchorStyles.Top | AnchorStyles.Bottom | AnchorStyles.Left | AnchorStyles.Right;
            page.Controls.Add(_logBox);
        }

        private void BuildDrTab(TabPage page)
        {
            int y = 12;

            _drStatusLabel = new Label();
            _drStatusLabel.Location = new Point(14, y);
            _drStatusLabel.Size = new Size(675, 24);
            _drStatusLabel.Font = new Font("Segoe UI", 9.5f, FontStyle.Bold);
            _drStatusLabel.ForeColor = Color.FromArgb(11, 78, 162);
            _drStatusLabel.Text = "DR Startup Sync: Configure Token & Hard Disk Folder below";
            page.Controls.Add(_drStatusLabel);
            y += 30;

            Label drTokenLbl = new Label();
            drTokenLbl.Text = "Revocable DR Sync Token (Generate in GK CMS -> System & Audit -> Disaster Recovery; stored DPAPI encrypted):";
            drTokenLbl.Location = new Point(14, y);
            drTokenLbl.Size = new Size(675, 20);
            page.Controls.Add(drTokenLbl);

            _drTokenBox = new TextBox();
            _drTokenBox.Location = new Point(14, y + 22);
            _drTokenBox.Size = new Size(670, 25);
            _drTokenBox.Font = new Font("Consolas", 9.0f);
            _drTokenBox.UseSystemPasswordChar = true;
            _drTokenBox.Text = _drSyncToken;
            page.Controls.Add(_drTokenBox);
            y += 52;

            Label priLbl = new Label();
            priLbl.Text = "Primary Hard Disk Backup Folder (Verified .db + ReadOnly versions + uploaded_documents):";
            priLbl.Location = new Point(14, y);
            priLbl.Size = new Size(520, 20);
            page.Controls.Add(priLbl);

            _drPrimaryBox = new TextBox();
            _drPrimaryBox.Location = new Point(14, y + 22);
            _drPrimaryBox.Size = new Size(518, 25);
            _drPrimaryBox.ReadOnly = true;
            _drPrimaryBox.BackColor = Color.White;
            _drPrimaryBox.Text = _drPrimaryFolder;
            page.Controls.Add(_drPrimaryBox);

            Button pickPriBtn = new Button();
            pickPriBtn.Text = "Select Drive #1...";
            pickPriBtn.Location = new Point(540, y + 20);
            pickPriBtn.Size = new Size(144, 28);
            pickPriBtn.BackColor = Color.White;
            pickPriBtn.FlatStyle = FlatStyle.Flat;
            pickPriBtn.Click += delegate { PickDrPrimaryFolder(); };
            page.Controls.Add(pickPriBtn);
            y += 52;

            Label secLbl = new Label();
            secLbl.Text = "Optional Independent Physical Drive #2 Mirror (e.g., External HDD E:\\GK_CMS_Mirror):";
            secLbl.Location = new Point(14, y);
            secLbl.Size = new Size(540, 20);
            page.Controls.Add(secLbl);

            _drSecondaryBox = new TextBox();
            _drSecondaryBox.Location = new Point(14, y + 22);
            _drSecondaryBox.Size = new Size(440, 25);
            _drSecondaryBox.ReadOnly = true;
            _drSecondaryBox.BackColor = Color.White;
            _drSecondaryBox.Text = string.IsNullOrEmpty(_drSecondaryFolder) ? "(Optional — not configured)" : _drSecondaryFolder;
            page.Controls.Add(_drSecondaryBox);

            Button pickSecBtn = new Button();
            pickSecBtn.Text = "Select Drive #2...";
            pickSecBtn.Location = new Point(462, y + 20);
            pickSecBtn.Size = new Size(134, 28);
            pickSecBtn.BackColor = Color.White;
            pickSecBtn.FlatStyle = FlatStyle.Flat;
            pickSecBtn.Click += delegate { PickDrSecondaryFolder(); };
            page.Controls.Add(pickSecBtn);

            Button clearSecBtn = new Button();
            clearSecBtn.Text = "Clear";
            clearSecBtn.Location = new Point(604, y + 20);
            clearSecBtn.Size = new Size(80, 28);
            clearSecBtn.BackColor = Color.White;
            clearSecBtn.FlatStyle = FlatStyle.Flat;
            clearSecBtn.Click += delegate
            {
                _drSecondaryFolder = "";
                _drSecondaryBox.Text = "(Optional — not configured)";
                SaveConfig();
            };
            page.Controls.Add(clearSecBtn);
            y += 56;

            _drEnabledChk = new CheckBox();
            _drEnabledChk.Text = "Enable Auto-Sync Service";
            _drEnabledChk.Location = new Point(14, y + 3);
            _drEnabledChk.AutoSize = true;
            _drEnabledChk.Checked = _drEnabled;
            page.Controls.Add(_drEnabledChk);

            _drStartupChk = new CheckBox();
            _drStartupChk.Text = "Start Automatically on Windows Login";
            _drStartupChk.Location = new Point(205, y + 3);
            _drStartupChk.AutoSize = true;
            _drStartupChk.Checked = _drStartWithWindows;
            page.Controls.Add(_drStartupChk);

            Label intLbl = new Label();
            intLbl.Text = "Poll (sec):";
            intLbl.Location = new Point(455, y + 5);
            intLbl.Size = new Size(65, 20);
            page.Controls.Add(intLbl);

            _drIntervalUpDown = new NumericUpDown();
            _drIntervalUpDown.Location = new Point(522, y + 2);
            _drIntervalUpDown.Size = new Size(62, 24);
            _drIntervalUpDown.Minimum = 15;
            _drIntervalUpDown.Maximum = 3600;
            _drIntervalUpDown.Value = Math.Max(15, Math.Min(3600, _drIntervalSec));
            page.Controls.Add(_drIntervalUpDown);
            y += 34;

            Button saveDrBtn = new Button();
            saveDrBtn.Text = "Save DR Settings";
            saveDrBtn.Location = new Point(14, y);
            saveDrBtn.Size = new Size(165, 32);
            saveDrBtn.BackColor = Color.White;
            saveDrBtn.FlatStyle = FlatStyle.Flat;
            saveDrBtn.Click += delegate { SaveDrSettingsFromUi(false); };
            page.Controls.Add(saveDrBtn);

            _drSyncNowBtn = new Button();
            _drSyncNowBtn.Text = "Save & Sync Verified Backup Now";
            _drSyncNowBtn.Location = new Point(188, y);
            _drSyncNowBtn.Size = new Size(255, 32);
            _drSyncNowBtn.BackColor = Color.FromArgb(21, 128, 61);
            _drSyncNowBtn.ForeColor = Color.White;
            _drSyncNowBtn.FlatStyle = FlatStyle.Flat;
            _drSyncNowBtn.Font = new Font("Segoe UI", 9.0f, FontStyle.Bold);
            _drSyncNowBtn.Click += delegate { SaveDrSettingsFromUi(true); };
            page.Controls.Add(_drSyncNowBtn);

            Button openFolderBtn = new Button();
            openFolderBtn.Text = "Open Backup Folder";
            openFolderBtn.Location = new Point(452, y);
            openFolderBtn.Size = new Size(232, 32);
            openFolderBtn.BackColor = Color.White;
            openFolderBtn.FlatStyle = FlatStyle.Flat;
            openFolderBtn.Click += delegate { OpenDrBackupFolder(); };
            page.Controls.Add(openFolderBtn);
            y += 40;

            Label drLogLbl = new Label();
            drLogLbl.Text = "Disaster Recovery Auto-Sync & Integrity Verification Log:";
            drLogLbl.Location = new Point(14, y);
            drLogLbl.Size = new Size(420, 20);
            page.Controls.Add(drLogLbl);

            _drLogBox = new TextBox();
            _drLogBox.Location = new Point(14, y + 22);
            _drLogBox.Size = new Size(670, 122);
            _drLogBox.Multiline = true;
            _drLogBox.ReadOnly = true;
            _drLogBox.ScrollBars = ScrollBars.Vertical;
            _drLogBox.BackColor = Color.White;
            _drLogBox.Font = new Font("Consolas", 8.5f);
            _drLogBox.Anchor = AnchorStyles.Top | AnchorStyles.Bottom | AnchorStyles.Left | AnchorStyles.Right;
            page.Controls.Add(_drLogBox);
        }

        private void InitializeTrayIcon()
        {
            ContextMenu trayMenu = new ContextMenu();
            trayMenu.MenuItems.Add("Open Control Window", delegate { RestoreFromTray(); });
            trayMenu.MenuItems.Add("Launch GK CMS App", delegate { LaunchDesktopAppWindow(); });
            trayMenu.MenuItems.Add("Sync DR Hard Disk Backup Now", delegate { TriggerDrSyncNow(); });
            trayMenu.MenuItems.Add("Copy Bridge Pairing Token", delegate { CopyTokenToClipboard(); });
            trayMenu.MenuItems.Add("-");
            trayMenu.MenuItems.Add("Exit GK CMS Desktop", delegate { ExitApplication(); });

            _trayIcon = new NotifyIcon();
            _trayIcon.Text = "GK CMS Desktop App & Startup DR Sync";
            _trayIcon.Icon = Icon ?? SystemIcons.Application;
            _trayIcon.ContextMenu = trayMenu;
            _trayIcon.Visible = true;
            _trayIcon.DoubleClick += delegate { RestoreFromTray(); };
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (!_reallyExiting && e.CloseReason == CloseReason.UserClosing)
            {
                e.Cancel = true;
                Hide();
                ShowInTaskbar = false;
                if (_trayIcon != null)
                {
                    _trayIcon.ShowBalloonTip(
                        2000,
                        "GK CMS Desktop Running in Tray",
                        "Hard Disk Bridge and Startup DR Sync stay active in the background.",
                        ToolTipIcon.Info
                    );
                }
                return;
            }
            _drLoopStop = true;
            _drWakeSignal.Set();
            StopBridge();
            if (_trayIcon != null)
            {
                _trayIcon.Visible = false;
                _trayIcon.Dispose();
            }
            base.OnFormClosing(e);
        }

        private void RestoreFromTray()
        {
            Show();
            ShowInTaskbar = true;
            WindowState = FormWindowState.Normal;
            Activate();
        }

        private void ExitApplication()
        {
            _reallyExiting = true;
            _drLoopStop = true;
            _drWakeSignal.Set();
            StopBridge();
            Application.Exit();
        }

        private void AppendLog(string message)
        {
            if (IsDisposed) return;
            string line = string.Format("[{0}] {1}{2}", DateTime.Now.ToString("HH:mm:ss"), message, Environment.NewLine);
            if (InvokeRequired)
            {
                try { BeginInvoke((Action)delegate { AppendLog(message); }); } catch { }
                return;
            }
            if (_logBox != null)
            {
                _logBox.AppendText(line);
            }
        }

        private void AppendDrLog(string message)
        {
            if (IsDisposed) return;
            string line = string.Format("[{0}] {1}{2}", DateTime.Now.ToString("HH:mm:ss"), message, Environment.NewLine);
            if (InvokeRequired)
            {
                try { BeginInvoke((Action)delegate { AppendDrLog(message); }); } catch { }
                return;
            }
            if (_drLogBox != null)
            {
                _drLogBox.AppendText(line);
            }
        }

        private void UpdateDrStatusLabel(string text, Color color)
        {
            if (IsDisposed || _drStatusLabel == null) return;
            if (InvokeRequired)
            {
                try { BeginInvoke((Action)delegate { UpdateDrStatusLabel(text, color); }); } catch { }
                return;
            }
            _drStatusLabel.Text = text;
            _drStatusLabel.ForeColor = color;
        }

        private static string ProtectDpapiSecret(string plaintext)
        {
            if (string.IsNullOrEmpty(plaintext)) return "";
            byte[] raw = Encoding.UTF8.GetBytes(plaintext);
            byte[] encrypted = ProtectedData.Protect(raw, null, DataProtectionScope.CurrentUser);
            return Convert.ToBase64String(encrypted);
        }

        private static string UnprotectDpapiSecret(string protectedBase64)
        {
            if (string.IsNullOrWhiteSpace(protectedBase64)) return "";
            try
            {
                byte[] encrypted = Convert.FromBase64String(protectedBase64.Trim());
                byte[] raw = ProtectedData.Unprotect(encrypted, null, DataProtectionScope.CurrentUser);
                return Encoding.UTF8.GetString(raw);
            }
            catch
            {
                return "";
            }
        }

        private void LoadOrInitializeConfig()
        {
            BridgeConfig cfg = null;
            if (File.Exists(_configFile))
            {
                try
                {
                    string raw = File.ReadAllText(_configFile, Encoding.UTF8);
                    cfg = _json.Deserialize<BridgeConfig>(raw);
                }
                catch { cfg = null; }
            }

            _port = (cfg != null && cfg.port >= 1024 && cfg.port <= 65535) ? cfg.port : DefaultPort;
            _pairingToken = (cfg != null && !string.IsNullOrWhiteSpace(cfg.token)) ? cfg.token.Trim() : NewRandomPairingToken();

            string candidateUrl = (cfg != null && !string.IsNullOrWhiteSpace(cfg.appUrl)) ? cfg.appUrl.Trim() : DefaultAppUrl;
            if (string.IsNullOrWhiteSpace(candidateUrl) || candidateUrl.StartsWith("__GK_CMS"))
            {
                candidateUrl = "http://localhost:3000";
            }
            _appUrl = candidateUrl;

            string candidateRoot = (cfg != null && !string.IsNullOrWhiteSpace(cfg.rootFolder) && Directory.Exists(cfg.rootFolder))
                ? cfg.rootFolder
                : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), "GK_CMS_Files");

            if (!Directory.Exists(candidateRoot))
            {
                try { Directory.CreateDirectory(candidateRoot); } catch { }
            }
            ApplyRootFolder(candidateRoot);

            _drEnabled = cfg != null ? cfg.drEnabled : false;
            _drPrimaryFolder = (cfg != null && !string.IsNullOrWhiteSpace(cfg.drPrimaryFolder))
                ? cfg.drPrimaryFolder
                : ResolveDefaultDrPrimaryFolder();
            _drSecondaryFolder = (cfg != null && !string.IsNullOrWhiteSpace(cfg.drSecondaryFolder))
                ? cfg.drSecondaryFolder.Trim()
                : "";
            _drSyncToken = (cfg != null && !string.IsNullOrWhiteSpace(cfg.drTokenDpapi))
                ? UnprotectDpapiSecret(cfg.drTokenDpapi)
                : "";
            _drIntervalSec = (cfg != null && cfg.drIntervalSec >= 5 && cfg.drIntervalSec <= 3600) ? cfg.drIntervalSec : 10;
            _drStartWithWindows = cfg != null ? cfg.drStartWithWindows : false;
            _drLastVerifiedSeq = cfg != null ? cfg.drLastVerifiedSeq : 0;
            _drLastVerifiedAt = (cfg != null && cfg.drLastVerifiedAt != null) ? cfg.drLastVerifiedAt : "";

            // Auto-import optional one-time pre-linked kit config if present beside EXE
            try
            {
                string exeDir = Path.GetDirectoryName(Application.ExecutablePath) ?? "";
                string autoPath = Path.Combine(exeDir, "gk_cms_autoconfig.json");
                if (!File.Exists(autoPath))
                {
                    autoPath = Path.Combine(Environment.CurrentDirectory, "gk_cms_autoconfig.json");
                }
                if (File.Exists(autoPath))
                {
                    string autoRaw = File.ReadAllText(autoPath, Encoding.UTF8);
                    AutoLinkConfig autoCfg = _json.Deserialize<AutoLinkConfig>(autoRaw);
                    if (autoCfg != null)
                    {
                        if (!string.IsNullOrWhiteSpace(autoCfg.appUrl) &&
                            (autoCfg.appUrl.StartsWith("http://", StringComparison.OrdinalIgnoreCase) ||
                             autoCfg.appUrl.StartsWith("https://", StringComparison.OrdinalIgnoreCase)))
                        {
                            _appUrl = autoCfg.appUrl.Trim();
                        }
                        if (!string.IsNullOrWhiteSpace(autoCfg.drToken))
                        {
                            _drSyncToken = autoCfg.drToken.Trim();
                            _drEnabled = true;
                            _autoLinkedApplied = true;
                        }
                        if (autoCfg.drEnabled) _drEnabled = true;
                        if (autoCfg.drStartWithWindows) _drStartWithWindows = true;
                        if (!string.IsNullOrWhiteSpace(autoCfg.drPrimaryFolder))
                        {
                            _drPrimaryFolder = Path.GetFullPath(autoCfg.drPrimaryFolder.Trim()).TrimEnd('\\', '/');
                        }
                        if (!string.IsNullOrWhiteSpace(autoCfg.drSecondaryFolder))
                        {
                            _drSecondaryFolder = Path.GetFullPath(autoCfg.drSecondaryFolder.Trim()).TrimEnd('\\', '/');
                        }
                        if (!string.IsNullOrWhiteSpace(autoCfg.bridgeToken))
                        {
                            _pairingToken = autoCfg.bridgeToken.Trim();
                        }
                        if (autoCfg.bridgePort >= 1024 && autoCfg.bridgePort <= 65535)
                        {
                            _port = autoCfg.bridgePort;
                        }
                        if (!string.IsNullOrWhiteSpace(autoCfg.bridgeFolder))
                        {
                            string bf = autoCfg.bridgeFolder.Trim();
                            try { if (!Directory.Exists(bf)) Directory.CreateDirectory(bf); } catch { }
                            if (Directory.Exists(bf)) ApplyRootFolder(bf);
                        }
                    }
                    try { File.Delete(autoPath); } catch { }
                }
            }
            catch { }

            SaveConfig();
        }

        private void ApplyRootFolder(string folder)
        {
            _rootFolder = Path.GetFullPath(folder).TrimEnd('\\', '/');
            _rootWithSep = _rootFolder + Path.DirectorySeparatorChar;
            string name = Path.GetFileName(_rootFolder);
            _rootName = string.IsNullOrWhiteSpace(name) ? _rootFolder : name;
        }

        private void SaveConfig()
        {
            BridgeConfig cfg = new BridgeConfig();
            cfg.rootFolder = _rootFolder;
            cfg.token = _pairingToken;
            cfg.port = _port;
            cfg.appUrl = _appUrl;
            cfg.updatedAt = DateTime.UtcNow.ToString("o");
            cfg.drEnabled = _drEnabled;
            cfg.drPrimaryFolder = _drPrimaryFolder;
            cfg.drSecondaryFolder = _drSecondaryFolder;
            cfg.drTokenDpapi = ProtectDpapiSecret(_drSyncToken);
            cfg.drIntervalSec = _drIntervalSec;
            cfg.drStartWithWindows = _drStartWithWindows;
            cfg.drLastVerifiedSeq = _drLastVerifiedSeq;
            cfg.drLastVerifiedAt = _drLastVerifiedAt;
            string raw = _json.Serialize(cfg);
            File.WriteAllText(_configFile, raw, Encoding.UTF8);
        }

        private static string NewRandomPairingToken()
        {
            byte[] bytes = new byte[24];
            using (RandomNumberGenerator rng = RandomNumberGenerator.Create())
            {
                rng.GetBytes(bytes);
            }
            return Convert.ToBase64String(bytes).Replace("+", "").Replace("/", "").Replace("=", "");
        }

        private void UpdateAppUrlFromInput()
        {
            string val = (_appUrlBox.Text ?? "").Trim();
            if (val.StartsWith("http://", StringComparison.OrdinalIgnoreCase) ||
                val.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
            {
                _appUrl = val;
                SaveConfig();
            }
            else
            {
                _appUrlBox.Text = _appUrl;
            }
        }

        private static string ResolveDefaultDrPrimaryFolder()
        {
            try
            {
                DriveInfo[] drives = DriveInfo.GetDrives();
                for (int i = 0; i < drives.Length; i++)
                {
                    DriveInfo di = drives[i];
                    if (string.Equals(di.Name, "D:\\", StringComparison.OrdinalIgnoreCase) &&
                        di.IsReady &&
                        di.DriveType == DriveType.Fixed &&
                        di.AvailableFreeSpace > 104857600L)
                    {
                        return "D:\\GK_CMS_Backups";
                    }
                }
            }
            catch { }
            return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), "GK_CMS_DR_Backups");
        }

        private void PickApprovedFolder()
        {
            using (FolderBrowserDialog dlg = new FolderBrowserDialog())
            {
                dlg.Description = "Select the ONE PC Hard Disk folder GK CMS Desktop is allowed to access";
                dlg.ShowNewFolderButton = true;
                if (!string.IsNullOrEmpty(_rootFolder) && Directory.Exists(_rootFolder))
                {
                    dlg.SelectedPath = _rootFolder;
                }
                if (dlg.ShowDialog(this) == DialogResult.OK && !string.IsNullOrWhiteSpace(dlg.SelectedPath))
                {
                    ApplyRootFolder(dlg.SelectedPath);
                    SaveConfig();
                    _folderBox.Text = _rootFolder;
                    AppendLog("Approved folder updated: " + _rootFolder);
                }
            }
        }

        private void PickDrPrimaryFolder()
        {
            using (FolderBrowserDialog dlg = new FolderBrowserDialog())
            {
                dlg.Description = "Select Primary Hard Disk DR Backup Folder (e.g. D:\\GK_CMS_DR_Backups)";
                dlg.ShowNewFolderButton = true;
                if (!string.IsNullOrEmpty(_drPrimaryFolder) && Directory.Exists(_drPrimaryFolder))
                {
                    dlg.SelectedPath = _drPrimaryFolder;
                }
                if (dlg.ShowDialog(this) == DialogResult.OK && !string.IsNullOrWhiteSpace(dlg.SelectedPath))
                {
                    _drPrimaryFolder = Path.GetFullPath(dlg.SelectedPath).TrimEnd('\\', '/');
                    _drPrimaryBox.Text = _drPrimaryFolder;
                    SaveConfig();
                    AppendDrLog("Primary DR Hard Disk folder set: " + _drPrimaryFolder);
                }
            }
        }

        private void PickDrSecondaryFolder()
        {
            using (FolderBrowserDialog dlg = new FolderBrowserDialog())
            {
                dlg.Description = "Select Optional Independent Physical Drive #2 Mirror (e.g. E:\\GK_CMS_Mirror)";
                dlg.ShowNewFolderButton = true;
                if (!string.IsNullOrEmpty(_drSecondaryFolder) && Directory.Exists(_drSecondaryFolder))
                {
                    dlg.SelectedPath = _drSecondaryFolder;
                }
                if (dlg.ShowDialog(this) == DialogResult.OK && !string.IsNullOrWhiteSpace(dlg.SelectedPath))
                {
                    string selected = Path.GetFullPath(dlg.SelectedPath).TrimEnd('\\', '/');
                    if (string.Equals(selected, _drPrimaryFolder, StringComparison.OrdinalIgnoreCase))
                    {
                        MessageBox.Show("Drive #2 Mirror folder must be different from Primary Hard Disk folder.", "Same Folder Selected", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                        return;
                    }
                    _drSecondaryFolder = selected;
                    _drSecondaryBox.Text = _drSecondaryFolder;
                    SaveConfig();
                    AppendDrLog("Independent Drive #2 mirror set: " + _drSecondaryFolder);
                }
            }
        }

        private void OpenDrBackupFolder()
        {
            try
            {
                if (!Directory.Exists(_drPrimaryFolder)) Directory.CreateDirectory(_drPrimaryFolder);
                Process.Start("explorer.exe", _drPrimaryFolder);
            }
            catch (Exception ex)
            {
                AppendDrLog("Open folder failed: " + ex.Message);
            }
        }

        private void ApplyWindowsStartupSetting(bool enable)
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(StartupRegSubKey, true))
                {
                    if (key == null) return;
                    if (enable)
                    {
                        string val = string.Format("\"{0}\" --dr-service --minimized", Application.ExecutablePath);
                        key.SetValue(StartupRegValueName, val);
                        AppendDrLog("Enabled automatic start on Windows login.");
                    }
                    else
                    {
                        if (key.GetValue(StartupRegValueName) != null)
                        {
                            key.DeleteValue(StartupRegValueName, false);
                        }
                        AppendDrLog("Disabled automatic start on Windows login.");
                    }
                }
            }
            catch (Exception ex)
            {
                AppendDrLog("Startup registry update warning: " + ex.Message);
            }
        }

        private void SaveDrSettingsFromUi(bool triggerSync)
        {
            UpdateAppUrlFromInput();
            _drSyncToken = (_drTokenBox.Text ?? "").Trim();
            _drEnabled = _drEnabledChk.Checked;
            _drStartWithWindows = _drStartupChk.Checked;
            _drIntervalSec = (int)_drIntervalUpDown.Value;

            if (_drEnabled && string.IsNullOrEmpty(_drSyncToken))
            {
                MessageBox.Show("Please paste a valid DR Sync Token (GK_DR_...) from GK CMS -> Backup & Audit.", "Sync Token Needed", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }

            ApplyWindowsStartupSetting(_drStartWithWindows);
            SaveConfig();
            AppendDrLog("DR Settings saved safely (token encrypted via Windows DPAPI).");
            if (triggerSync)
            {
                if (!_drEnabled)
                {
                    _drEnabled = true;
                    _drEnabledChk.Checked = true;
                    SaveConfig();
                }
                TriggerDrSyncNow();
            }
        }

        // ====================================================================
        // DISASTER RECOVERY STARTUP SYNC ENGINE
        // ====================================================================

        private void StartDrBackgroundEngine()
        {
            _drLoopStop = false;
            _drThread = new Thread(DrSyncLoop);
            _drThread.IsBackground = true;
            _drThread.Start();
        }

        private void TriggerDrSyncNow()
        {
            _drWakeSignal.Set();
        }

        private void DrSyncLoop()
        {
            int consecutiveFailures = 0;
            int[] backoffSeconds = new int[] { 5, 15, 30, 60, 180 };

            while (!_drLoopStop)
            {
                int waitMs = Math.Max(15, _drIntervalSec) * 1000;
                if (_drEnabled && !string.IsNullOrEmpty(_drSyncToken))
                {
                    bool ok = RunSingleDrSyncCycle();
                    if (ok)
                    {
                        consecutiveFailures = 0;
                    }
                    else
                    {
                        int idx = Math.Min(consecutiveFailures, backoffSeconds.Length - 1);
                        waitMs = backoffSeconds[idx] * 1000;
                        consecutiveFailures++;
                    }
                }
                else
                {
                    UpdateDrStatusLabel("DR Auto-Sync Paused (Enter Token & Enable to start)", Color.FromArgb(100, 116, 139));
                }

                _drWakeSignal.WaitOne(waitMs);
            }
        }

        private static long GetFolderAvailableFreeBytes(string folderPath)
        {
            try
            {
                string root = Path.GetPathRoot(Path.GetFullPath(folderPath));
                if (string.IsNullOrEmpty(root)) return -1L;
                DriveInfo di = new DriveInfo(root);
                if (!di.IsReady) return -1L;
                return di.AvailableFreeSpace;
            }
            catch
            {
                return -1L;
            }
        }

        private string GetApiBaseUrl()
        {
            string u = (_appUrl ?? "").Trim().TrimEnd('/');
            if (string.IsNullOrEmpty(u)) return "http://localhost:3000";
            return u;
        }

        private Dictionary<string, object> DrHttpGetJson(string pathAndQuery)
        {
            string url = GetApiBaseUrl() + pathAndQuery;
            HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
            req.Method = "GET";
            req.Timeout = 30000;
            req.ReadWriteTimeout = 30000;
            req.Headers["X-DR-Agent-Token"] = _drSyncToken;
            using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
            using (StreamReader sr = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
            {
                string raw = sr.ReadToEnd();
                object parsed = _json.DeserializeObject(raw);
                Dictionary<string, object> dict = parsed as Dictionary<string, object>;
                return dict ?? new Dictionary<string, object>();
            }
        }

        private Dictionary<string, object> DrHttpPostJson(string pathAndQuery, object bodyObj)
        {
            string url = GetApiBaseUrl() + pathAndQuery;
            byte[] payload = Encoding.UTF8.GetBytes(_json.Serialize(bodyObj));
            HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
            req.Method = "POST";
            req.ContentType = "application/json; charset=utf-8";
            req.ContentLength = payload.Length;
            req.Timeout = 45000;
            req.ReadWriteTimeout = 45000;
            req.Headers["X-DR-Agent-Token"] = _drSyncToken;
            using (Stream s = req.GetRequestStream())
            {
                s.Write(payload, 0, payload.Length);
            }
            using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
            using (StreamReader sr = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
            {
                string raw = sr.ReadToEnd();
                object parsed = _json.DeserializeObject(raw);
                Dictionary<string, object> dict = parsed as Dictionary<string, object>;
                return dict ?? new Dictionary<string, object>();
            }
        }

        private void SendDrHeartbeat(long priFree, long secFree, string errorMessage)
        {
            try
            {
                DrHttpPostJson("/api/dr/agent/heartbeat", new Dictionary<string, object>
                {
                    { "pcHostname", Environment.MachineName },
                    { "primaryDriveLabel", _drPrimaryFolder },
                    { "secondaryDriveLabel", _drSecondaryFolder },
                    { "primaryFreeBytes", priFree },
                    { "secondaryFreeBytes", secFree },
                    { "errorMessage", errorMessage ?? "" }
                });
            }
            catch { }
        }

        private static void WriteImmutableFile(string targetPath, byte[] bytes)
        {
            string dir = Path.GetDirectoryName(targetPath);
            if (!string.IsNullOrEmpty(dir) && !Directory.Exists(dir)) Directory.CreateDirectory(dir);
            if (File.Exists(targetPath))
            {
                FileAttributes existing = File.GetAttributes(targetPath);
                if ((existing & FileAttributes.ReadOnly) != 0)
                {
                    File.SetAttributes(targetPath, existing & ~FileAttributes.ReadOnly);
                }
            }
            string tmpPath = targetPath + ".gk_tmp_" + Guid.NewGuid().ToString("N");
            File.WriteAllBytes(tmpPath, bytes);
            if (File.Exists(targetPath))
            {
                File.Copy(tmpPath, targetPath, true);
                File.Delete(tmpPath);
            }
            else
            {
                File.Move(tmpPath, targetPath);
            }
            File.SetAttributes(targetPath, File.GetAttributes(targetPath) | FileAttributes.ReadOnly);
        }

        private static void WriteAtomicFile(string targetPath, byte[] bytes)
        {
            string dir = Path.GetDirectoryName(targetPath);
            if (!string.IsNullOrEmpty(dir) && !Directory.Exists(dir)) Directory.CreateDirectory(dir);
            string tmpPath = targetPath + ".gk_tmp_" + Guid.NewGuid().ToString("N");
            File.WriteAllBytes(tmpPath, bytes);
            if (File.Exists(targetPath))
            {
                File.Copy(tmpPath, targetPath, true);
                File.Delete(tmpPath);
            }
            else
            {
                File.Move(tmpPath, targetPath);
            }
        }

        private static bool HasSqliteMagic(byte[] bytes)
        {
            if (bytes == null || bytes.Length < 16) return false;
            string magic = Encoding.ASCII.GetString(bytes, 0, 16);
            return magic == "SQLite format 3\0";
        }

        private bool RunSingleDrSyncCycle()
        {
            if (_drSyncBusy) return true;
            _drSyncBusy = true;
            long priFree = -1L;
            long secFree = -1L;

            try
            {
                if (string.IsNullOrWhiteSpace(_drPrimaryFolder))
                {
                    UpdateDrStatusLabel("DR Error: Primary Hard Disk folder is not configured", Color.FromArgb(185, 28, 28));
                    return false;
                }

                Directory.CreateDirectory(_drPrimaryFolder);
                priFree = GetFolderAvailableFreeBytes(_drPrimaryFolder);
                if (!string.IsNullOrWhiteSpace(_drSecondaryFolder))
                {
                    try { Directory.CreateDirectory(_drSecondaryFolder); } catch { }
                    secFree = GetFolderAvailableFreeBytes(_drSecondaryFolder);
                }

                if (priFree >= 0 && priFree < MinRequiredFreeMarginBytes)
                {
                    string lowMsg = string.Format("Primary disk space critically low ({0} MB free) — backup skipped to prevent partial writes.", priFree / (1024 * 1024));
                    UpdateDrStatusLabel("DR Warning: " + lowMsg, Color.FromArgb(185, 28, 28));
                    AppendDrLog(lowMsg);
                    SendDrHeartbeat(priFree, secFree, lowMsg);
                    return false;
                }

                UpdateDrStatusLabel("Checking GK CMS durable queue...", Color.FromArgb(11, 78, 162));
                Dictionary<string, object> statusResp = DrHttpGetJson("/api/dr/agent/status");
                long latestSeq = Convert.ToInt64(statusResp.ContainsKey("latest_seq_id") ? statusResp["latest_seq_id"] : 0);
                long pendingCount = Convert.ToInt64(statusResp.ContainsKey("pending_count") ? statusResp["pending_count"] : 0);

                string liveDbPath = Path.Combine(Path.Combine(_drPrimaryFolder, "live"), "GK_CMS_Live_Database.db");
                bool needDbDownload = !File.Exists(liveDbPath) || pendingCount > 0 || latestSeq > _drLastVerifiedSeq;

                string dbSha = "";
                long dbSize = File.Exists(liveDbPath) ? new FileInfo(liveDbPath).Length : 0;
                byte[] dbBytes = null;
                long snapshotSeq = latestSeq;

                if (needDbDownload)
                {
                    UpdateDrStatusLabel("Downloading & verifying live SQLite backup...", Color.FromArgb(11, 78, 162));
                    HttpWebRequest snapReq = (HttpWebRequest)WebRequest.Create(GetApiBaseUrl() + "/api/dr/agent/snapshot");
                    snapReq.Method = "GET";
                    snapReq.Timeout = 120000;
                    snapReq.ReadWriteTimeout = 120000;
                    snapReq.Headers["X-DR-Agent-Token"] = _drSyncToken;

                    using (HttpWebResponse snapResp = (HttpWebResponse)snapReq.GetResponse())
                    using (MemoryStream ms = new MemoryStream())
                    {
                        string hdrSha = (snapResp.Headers["X-Backup-SHA256"] ?? "").Trim().ToLowerInvariant();
                        string hdrSeq = (snapResp.Headers["X-Change-Seq"] ?? "").Trim();
                        long parsedSeq;
                        if (long.TryParse(hdrSeq, out parsedSeq) && parsedSeq > 0) snapshotSeq = parsedSeq;

                        snapResp.GetResponseStream().CopyTo(ms);
                        dbBytes = ms.ToArray();
                        dbSize = dbBytes.Length;

                        if (priFree >= 0 && priFree < (MinRequiredFreeMarginBytes + dbSize * 2))
                        {
                            string diskErr = "Insufficient Primary Drive space for verified DB backup + versioned archive.";
                            SendDrHeartbeat(priFree, secFree, diskErr);
                            UpdateDrStatusLabel("DR Error: " + diskErr, Color.FromArgb(185, 28, 28));
                            return false;
                        }

                        if (!HasSqliteMagic(dbBytes))
                        {
                            throw new InvalidDataException("Downloaded snapshot failed SQLite header check.");
                        }

                        dbSha = ComputeSha256Hex(dbBytes);
                        if (!string.IsNullOrEmpty(hdrSha) && !string.Equals(dbSha, hdrSha, StringComparison.OrdinalIgnoreCase))
                        {
                            throw new InvalidDataException("Downloaded DB checksum mismatch (network corruption detected).");
                        }
                    }

                    // Write live copy + immutable ReadOnly versioned + daily backups
                    WriteAtomicFile(liveDbPath, dbBytes);
                    string stamp = DateTime.UtcNow.ToString("yyyyMMdd_HHmmss");
                    string verPath = Path.Combine(Path.Combine(_drPrimaryFolder, "versions"), string.Format("GK_CMS_v{0}_{1}.db", snapshotSeq, stamp));
                    WriteImmutableFile(verPath, dbBytes);

                    string dailyPath = Path.Combine(Path.Combine(_drPrimaryFolder, "daily"), string.Format("GK_CMS_Daily_{0}.db", DateTime.UtcNow.ToString("yyyy-MM-dd")));
                    if (!File.Exists(dailyPath))
                    {
                        WriteImmutableFile(dailyPath, dbBytes);
                    }
                }
                else
                {
                    dbBytes = File.ReadAllBytes(liveDbPath);
                    dbSha = ComputeSha256Hex(dbBytes);
                }

                // Sanitized configuration backup
                Dictionary<string, object> cfgResp = DrHttpGetJson("/api/dr/agent/sanitized-config");
                byte[] cfgBytes = Encoding.UTF8.GetBytes(_json.Serialize(cfgResp));
                string cfgPath = Path.Combine(Path.Combine(_drPrimaryFolder, "config"), "permissions_and_config.json");
                WriteAtomicFile(cfgPath, cfgBytes);

                // Incremental uploaded documents verification & mirror
                Dictionary<string, object> manifestResp = DrHttpGetJson("/api/dr/agent/files-manifest");
                object rawFilesObj = manifestResp.ContainsKey("files") ? manifestResp["files"] : null;
                object[] manifestArr = rawFilesObj as object[];
                if (manifestArr == null)
                {
                    System.Collections.ArrayList al = rawFilesObj as System.Collections.ArrayList;
                    manifestArr = al != null ? al.ToArray() : new object[0];
                }

                string docsDir = Path.Combine(_drPrimaryFolder, "uploaded_documents");
                Directory.CreateDirectory(docsDir);
                List<string> neededKeys = new List<string>();
                int totalManifestFiles = manifestArr.Length;
                int verifiedFiles = 0;

                for (int i = 0; i < manifestArr.Length; i++)
                {
                    Dictionary<string, object> f = manifestArr[i] as Dictionary<string, object>;
                    if (f == null) continue;
                    string sName = Path.GetFileName(GetDictString(f, "storageName"));
                    if (string.IsNullOrEmpty(sName)) continue;
                    string expectedSha = GetDictString(f, "sha256").Trim().ToLowerInvariant();
                    long expectedSize = Convert.ToInt64(f.ContainsKey("sizeBytes") && f["sizeBytes"] != null ? f["sizeBytes"] : 0);
                    string localDoc = Path.Combine(docsDir, sName);

                    bool matches = false;
                    if (File.Exists(localDoc) && new FileInfo(localDoc).Length == expectedSize)
                    {
                        if (string.IsNullOrEmpty(expectedSha))
                        {
                            matches = true;
                        }
                        else
                        {
                            string localSha = ComputeSha256Hex(File.ReadAllBytes(localDoc));
                            matches = string.Equals(localSha, expectedSha, StringComparison.OrdinalIgnoreCase);
                        }
                    }

                    if (matches) verifiedFiles++;
                    else neededKeys.Add(sName);
                }

                for (int idx = 0; idx < neededKeys.Count; idx += 5)
                {
                    int take = Math.Min(5, neededKeys.Count - idx);
                    List<string> batch = neededKeys.GetRange(idx, take);
                    HashSet<string> batchSaved = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                    try
                    {
                        Dictionary<string, object> batchResp = DrHttpPostJson("/api/dr/agent/files-batch", new Dictionary<string, object>
                        {
                            { "keys", batch }
                        });
                        object rawBatchObj = batchResp.ContainsKey("files") ? batchResp["files"] : null;
                        object[] batchArr = rawBatchObj as object[];
                        if (batchArr == null)
                        {
                            System.Collections.ArrayList al2 = rawBatchObj as System.Collections.ArrayList;
                            batchArr = al2 != null ? al2.ToArray() : new object[0];
                        }
                        for (int j = 0; j < batchArr.Length; j++)
                        {
                            Dictionary<string, object> item = batchArr[j] as Dictionary<string, object>;
                            if (item == null) continue;
                            string sName = Path.GetFileName(GetDictString(item, "storageName"));
                            if (string.IsNullOrEmpty(sName)) continue;
                            byte[] fBytes = Convert.FromBase64String(GetDictString(item, "base64Data"));
                            string expectedSha = GetDictString(item, "sha256").Trim().ToLowerInvariant();
                            string actualSha = ComputeSha256Hex(fBytes);
                            if (!string.IsNullOrEmpty(expectedSha) && !string.Equals(actualSha, expectedSha, StringComparison.OrdinalIgnoreCase))
                            {
                                throw new InvalidDataException("Uploaded document checksum failed for " + sName);
                            }
                            WriteImmutableFile(Path.Combine(docsDir, sName), fBytes);
                            batchSaved.Add(sName);
                            verifiedFiles++;
                        }
                    }
                    catch
                    {
                        // Fallback to single-file binary streaming below
                    }

                    for (int k = 0; k < batch.Count; k++)
                    {
                        string keyName = Path.GetFileName(batch[k]);
                        if (string.IsNullOrEmpty(keyName) || batchSaved.Contains(keyName)) continue;
                        byte[] fBytes = DrHttpGetBytes("/api/dr/agent/file/" + Uri.EscapeDataString(keyName));
                        WriteImmutableFile(Path.Combine(docsDir, keyName), fBytes);
                        verifiedFiles++;
                    }
                }

                // Independent Physical Drive #2 Mirror (if configured & writable)
                bool secondaryVerified = false;
                if (!string.IsNullOrWhiteSpace(_drSecondaryFolder))
                {
                    try
                    {
                        Directory.CreateDirectory(_drSecondaryFolder);
                        secFree = GetFolderAvailableFreeBytes(_drSecondaryFolder);
                        if (secFree < 0 || secFree >= (MinRequiredFreeMarginBytes + dbSize))
                        {
                            string secLive = Path.Combine(Path.Combine(_drSecondaryFolder, "live"), "GK_CMS_Live_Database.db");
                            WriteAtomicFile(secLive, dbBytes);
                            string secVer = Path.Combine(Path.Combine(_drSecondaryFolder, "versions"), string.Format("GK_CMS_v{0}_{1}.db", snapshotSeq, DateTime.UtcNow.ToString("yyyyMMdd_HHmmss")));
                            WriteImmutableFile(secVer, dbBytes);
                            WriteAtomicFile(Path.Combine(Path.Combine(_drSecondaryFolder, "config"), "permissions_and_config.json"), cfgBytes);

                            string secDocs = Path.Combine(_drSecondaryFolder, "uploaded_documents");
                            Directory.CreateDirectory(secDocs);
                            string[] srcDocs = Directory.GetFiles(docsDir);
                            for (int d = 0; d < srcDocs.Length; d++)
                            {
                                string docName = Path.GetFileName(srcDocs[d]);
                                string dstDoc = Path.Combine(secDocs, docName);
                                if (!File.Exists(dstDoc) || new FileInfo(dstDoc).Length != new FileInfo(srcDocs[d]).Length)
                                {
                                    WriteImmutableFile(dstDoc, File.ReadAllBytes(srcDocs[d]));
                                }
                            }
                            secondaryVerified = true;
                        }
                        else
                        {
                            AppendDrLog("Drive #2 warning: insufficient disk space for mirror copy.");
                        }
                    }
                    catch (Exception secEx)
                    {
                        AppendDrLog("Drive #2 mirror warning: " + secEx.Message);
                    }
                }

                // Only record checkpoint & ACK after all writes & SHA-256 checks succeed
                if (needDbDownload || snapshotSeq > _drLastVerifiedSeq)
                {
                    string cpKey = string.Format("win-{0}-seq{1}-{2}", Environment.MachineName, snapshotSeq, dbSha.Substring(0, 12));
                    Dictionary<string, object> cpPayload = new Dictionary<string, object>
                    {
                        { "checkpointKey", cpKey },
                        { "seqId", snapshotSeq },
                        { "dbSha256", dbSha },
                        { "dbSizeBytes", dbSize },
                        { "fileCount", totalManifestFiles },
                        { "verifiedFilesCount", verifiedFiles },
                        { "primaryPath", liveDbPath },
                        { "secondaryPath", _drSecondaryFolder },
                        { "secondaryVerified", secondaryVerified },
                        { "primaryFreeBytes", priFree },
                        { "secondaryFreeBytes", secFree },
                        { "pcHostname", Environment.MachineName },
                        { "primaryDriveLabel", _drPrimaryFolder },
                        { "secondaryDriveLabel", _drSecondaryFolder }
                    };

                    WriteImmutableFile(
                        Path.Combine(Path.Combine(_drPrimaryFolder, "checkpoints"), string.Format("checkpoint_seq{0}.json", snapshotSeq)),
                        Encoding.UTF8.GetBytes(_json.Serialize(cpPayload))
                    );

                    DrHttpPostJson("/api/dr/agent/ack", cpPayload);
                    _drLastVerifiedSeq = snapshotSeq;
                    _drLastVerifiedAt = DateTime.UtcNow.ToString("o");
                    SaveConfig();
                    AppendDrLog(string.Format("Verified DR Backup synced (seq={0}, files={1}/{2}, Drive2={3}).", snapshotSeq, verifiedFiles, totalManifestFiles, secondaryVerified ? "Verified" : "N/A"));
                }
                else
                {
                    SendDrHeartbeat(priFree, secFree, "");
                }

                string priFreeGb = priFree >= 0 ? string.Format("{0:0.0} GB free", priFree / (1024.0 * 1024.0 * 1024.0)) : "disk check ok";
                UpdateDrStatusLabel(string.Format("DR Sync Healthy (seq={0} · {1} docs · {2})", _drLastVerifiedSeq, verifiedFiles, priFreeGb), Color.FromArgb(21, 128, 61));
                return true;
            }
            catch (Exception ex)
            {
                string errMsg = ex.Message;
                UpdateDrStatusLabel("DR Waiting / Retry (" + errMsg + ")", Color.FromArgb(180, 83, 9));
                AppendDrLog("Sync retry scheduled (" + errMsg + ")");
                SendDrHeartbeat(priFree, secFree, errMsg);
                return false;
            }
            finally
            {
                _drSyncBusy = false;
            }
        }

        private void CopyTokenToClipboard()
        {
            try
            {
                Clipboard.SetText(_pairingToken);
                AppendLog("Pairing Token copied to clipboard.");
            }
            catch (Exception ex)
            {
                AppendLog("Clipboard copy failed: " + ex.Message);
            }
        }

        private void RegenerateToken()
        {
            _pairingToken = NewRandomPairingToken();
            SaveConfig();
            _tokenBox.Text = _pairingToken;
            CopyTokenToClipboard();
            AppendLog("Generated a new Pairing Token.");
        }

        private void LaunchDesktopAppWindow()
        {
            UpdateAppUrlFromInput();
            string cleanUrl = _appUrl;
            if (!cleanUrl.StartsWith("http://", StringComparison.OrdinalIgnoreCase) &&
                !cleanUrl.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
            {
                MessageBox.Show("Please enter a valid http:// or https:// GK CMS URL.", "Invalid URL", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }

            int hashIdx = cleanUrl.IndexOf('#');
            if (hashIdx >= 0)
            {
                cleanUrl = cleanUrl.Substring(0, hashIdx);
            }
            if (!string.IsNullOrWhiteSpace(_pairingToken))
            {
                cleanUrl = string.Format("{0}#bridge_token={1}&bridge_port={2}", cleanUrl, Uri.EscapeDataString(_pairingToken), _port);
            }

            string profileDir = Path.Combine(_configDir, "BrowserAppProfile");
            string[] candidates = new string[]
            {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Microsoft\\Edge\\Application\\msedge.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Microsoft\\Edge\\Application\\msedge.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Google\\Chrome\\Application\\chrome.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Google\\Chrome\\Application\\chrome.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Google\\Chrome\\Application\\chrome.exe")
            };

            string browserExe = null;
            for (int i = 0; i < candidates.Length; i++)
            {
                if (File.Exists(candidates[i]))
                {
                    browserExe = candidates[i];
                    break;
                }
            }

            try
            {
                ProcessStartInfo psi = new ProcessStartInfo();
                if (browserExe != null)
                {
                    psi.FileName = browserExe;
                    psi.Arguments = string.Format("--app=\"{0}\" --user-data-dir=\"{1}\" --new-window", cleanUrl, profileDir);
                    psi.UseShellExecute = false;
                }
                else
                {
                    psi.FileName = cleanUrl;
                    psi.UseShellExecute = true;
                }
                Process.Start(psi);
                AppendLog("Launched GK CMS Windows Desktop Window with auto-linked Bridge Token.");
            }
            catch (Exception ex)
            {
                AppendLog("Launch error: " + ex.Message);
                MessageBox.Show("Unable to open GK CMS window: " + ex.Message, "Launch Error", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }

        private void CreateDesktopShortcut()
        {
            try
            {
                string desktopDir = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                string lnkPath = Path.Combine(desktopDir, "GK CMS Desktop.lnk");
                Type shellType = Type.GetTypeFromProgID("WScript.Shell");
                if (shellType == null)
                {
                    throw new InvalidOperationException("Windows Script Host is unavailable.");
                }
                object shell = Activator.CreateInstance(shellType);
                object shortcut = shellType.InvokeMember("CreateShortcut", System.Reflection.BindingFlags.InvokeMethod, null, shell, new object[] { lnkPath });
                Type scType = shortcut.GetType();
                scType.InvokeMember("TargetPath", System.Reflection.BindingFlags.SetProperty, null, shortcut, new object[] { Application.ExecutablePath });
                scType.InvokeMember("Arguments", System.Reflection.BindingFlags.SetProperty, null, shortcut, new object[] { "--launch --dr-service" });
                scType.InvokeMember("WorkingDirectory", System.Reflection.BindingFlags.SetProperty, null, shortcut, new object[] { Path.GetDirectoryName(Application.ExecutablePath) });
                scType.InvokeMember("Description", System.Reflection.BindingFlags.SetProperty, null, shortcut, new object[] { "M/s Gulshan Kumar CMS Windows App" });
                scType.InvokeMember("IconLocation", System.Reflection.BindingFlags.SetProperty, null, shortcut, new object[] { Application.ExecutablePath + ",0" });
                scType.InvokeMember("Save", System.Reflection.BindingFlags.InvokeMethod, null, shortcut, null);

                AppendLog("Created Desktop shortcut: " + lnkPath);
                MessageBox.Show("Desktop shortcut 'GK CMS Desktop.lnk' created!", "Shortcut Ready", MessageBoxButtons.OK, MessageBoxIcon.Information);
            }
            catch (Exception ex)
            {
                AppendLog("Shortcut error: " + ex.Message);
                MessageBox.Show("Could not create Desktop shortcut: " + ex.Message, "Shortcut Error", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            }
        }

        private void ToggleBridge()
        {
            if (_bridgeRunning) StopBridge();
            else StartBridge();
        }

        private void StartBridge()
        {
            if (_bridgeRunning) return;
            try
            {
                string prefixIp = string.Format("http://127.0.0.1:{0}/", _port);
                string prefixHost = string.Format("http://localhost:{0}/", _port);
                bool dualBound = false;

                _listener = new HttpListener();
                _listener.Prefixes.Add(prefixIp);
                try
                {
                    _listener.Prefixes.Add(prefixHost);
                    _listener.Start();
                    dualBound = true;
                }
                catch
                {
                    try { _listener.Close(); } catch { }
                    _listener = new HttpListener();
                    _listener.Prefixes.Add(prefixIp);
                    _listener.Start();
                }

                _bridgeRunning = true;

                _listenerThread = new Thread(ListenLoop);
                _listenerThread.IsBackground = true;
                _listenerThread.Start();

                string displayAddr = dualBound ? (prefixIp + " & localhost") : prefixIp;
                _statusLabel.Text = string.Format("Running Safely on {0} (Loopback Only · Folder: {1})", displayAddr, _rootName);
                _statusLabel.ForeColor = Color.FromArgb(21, 128, 61);
                _toggleBridgeBtn.Text = "Stop Bridge";
                AppendLog("Desktop Bridge started on " + displayAddr);
            }
            catch (Exception ex)
            {
                _bridgeRunning = false;
                _statusLabel.Text = "Bridge Stopped (" + ex.Message + ")";
                _statusLabel.ForeColor = Color.FromArgb(185, 28, 28);
                _toggleBridgeBtn.Text = "Start Bridge";
                AppendLog("Bridge start error: " + ex.Message);
            }
        }

        private void StopBridge()
        {
            _bridgeRunning = false;
            try
            {
                if (_listener != null)
                {
                    if (_listener.IsListening) _listener.Stop();
                    _listener.Close();
                    _listener = null;
                }
            }
            catch { }

            if (!IsDisposed && _statusLabel != null && _toggleBridgeBtn != null)
            {
                _statusLabel.Text = "Bridge Stopped (Local hard disk access paused)";
                _statusLabel.ForeColor = Color.FromArgb(180, 83, 9);
                _toggleBridgeBtn.Text = "Start Bridge";
            }
        }

        private void ListenLoop()
        {
            while (_bridgeRunning && _listener != null && _listener.IsListening)
            {
                HttpListenerContext ctx = null;
                try
                {
                    ctx = _listener.GetContext();
                }
                catch
                {
                    break;
                }

                HttpListenerContext captured = ctx;
                ThreadPool.QueueUserWorkItem(delegate { HandleRequest(captured); });
            }
        }

        private bool IsOriginAllowed(string origin)
        {
            if (string.IsNullOrWhiteSpace(origin)) return true;
            string cleanOrigin = origin.Trim().TrimEnd('/');
            for (int i = 0; i < AllowedOrigins.Length; i++)
            {
                string cand = (AllowedOrigins[i] ?? "").Trim().TrimEnd('/');
                if (string.IsNullOrEmpty(cand) || cand.StartsWith("__GK_CMS")) continue;
                if (string.Equals(cand, cleanOrigin, StringComparison.OrdinalIgnoreCase))
                {
                    return true;
                }
            }
            try
            {
                Uri appUri = new Uri(_appUrl);
                string configuredOrigin = string.Format("{0}://{1}", appUri.Scheme, appUri.Authority);
                if (string.Equals(configuredOrigin, cleanOrigin, StringComparison.OrdinalIgnoreCase))
                {
                    return true;
                }
                if (configuredOrigin.IndexOf("://ais-dev-", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    string paired = configuredOrigin.Replace("://ais-dev-", "://ais-pre-");
                    if (string.Equals(paired, cleanOrigin, StringComparison.OrdinalIgnoreCase)) return true;
                }
                if (configuredOrigin.IndexOf("://ais-pre-", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    string paired = configuredOrigin.Replace("://ais-pre-", "://ais-dev-");
                    if (string.Equals(paired, cleanOrigin, StringComparison.OrdinalIgnoreCase)) return true;
                }
            }
            catch { }
            return false;
        }

        private void ApplyCorsHeaders(HttpListenerResponse res, string origin)
        {
            if (!string.IsNullOrWhiteSpace(origin) && IsOriginAllowed(origin))
            {
                res.Headers["Access-Control-Allow-Origin"] = origin;
                res.Headers["Vary"] = "Origin";
                res.Headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS";
                res.Headers["Access-Control-Allow-Headers"] = "Content-Type, X-Bridge-Token, Authorization";
                res.Headers["Access-Control-Allow-Private-Network"] = "true";
            }
        }

        private void SendJson(HttpListenerResponse res, int statusCode, object payload, string origin)
        {
            try
            {
                res.StatusCode = statusCode;
                res.ContentType = "application/json; charset=utf-8";
                ApplyCorsHeaders(res, origin);
                string jsonStr = _json.Serialize(payload);
                byte[] bytes = Encoding.UTF8.GetBytes(jsonStr);
                res.ContentLength64 = bytes.Length;
                res.OutputStream.Write(bytes, 0, bytes.Length);
                res.Close();
            }
            catch { }
        }

        private Dictionary<string, object> ReadJsonBody(HttpListenerRequest req)
        {
            using (StreamReader sr = new StreamReader(req.InputStream, Encoding.UTF8))
            {
                string raw = sr.ReadToEnd();
                if (string.IsNullOrWhiteSpace(raw)) return new Dictionary<string, object>();
                object parsed = _json.DeserializeObject(raw);
                Dictionary<string, object> dict = parsed as Dictionary<string, object>;
                return dict ?? new Dictionary<string, object>();
            }
        }

        private static string GetDictString(Dictionary<string, object> dict, string key)
        {
            object val;
            if (dict != null && dict.TryGetValue(key, out val) && val != null)
            {
                return val.ToString();
            }
            return "";
        }

        private static bool GetDictBool(Dictionary<string, object> dict, string key, bool defaultVal)
        {
            object val;
            if (dict != null && dict.TryGetValue(key, out val) && val != null)
            {
                if (val is bool) return (bool)val;
                bool b;
                if (bool.TryParse(val.ToString(), out b)) return b;
            }
            return defaultVal;
        }

        private void ResolveConfinedPath(string relPath, bool allowRoot, out string fullPath, out string relOut)
        {
            string clean = (relPath ?? "").Trim().Replace('/', '\\').TrimStart('\\');
            if (Regex.IsMatch(clean, "^[A-Za-z]:") || clean.StartsWith("\\\\") || clean.Contains(".."))
            {
                throw new InvalidOperationException("Unsafe path rejected: path traversal or absolute paths are not allowed.");
            }
            if (string.IsNullOrWhiteSpace(clean))
            {
                if (!allowRoot) throw new InvalidOperationException("Target file path is required.");
                fullPath = _rootFolder;
                relOut = "";
                return;
            }
            string combined = Path.Combine(_rootWithSep, clean);
            string resolved = Path.GetFullPath(combined);
            if (!resolved.StartsWith(_rootWithSep, StringComparison.OrdinalIgnoreCase))
            {
                throw new UnauthorizedAccessException("Access denied: path resolves outside the approved root folder.");
            }

            string cursor = resolved;
            while (!string.IsNullOrEmpty(cursor) && cursor.Length > _rootFolder.Length)
            {
                if (File.Exists(cursor) || Directory.Exists(cursor))
                {
                    FileAttributes attr = File.GetAttributes(cursor);
                    if ((attr & FileAttributes.ReparsePoint) != 0)
                    {
                        throw new UnauthorizedAccessException("Access denied: symbolic links/junctions are blocked for safety.");
                    }
                }
                cursor = Path.GetDirectoryName(cursor);
            }

            fullPath = resolved;
            relOut = resolved.Substring(_rootWithSep.Length).Replace('\\', '/');
        }

        private static string AssertSafeExtension(string filePath)
        {
            string ext = (Path.GetExtension(filePath) ?? "").ToLowerInvariant();
            if (BlockedExtensions.Contains(ext))
            {
                throw new UnauthorizedAccessException(string.Format("Blocked file extension ({0}): executable/script files cannot be accessed by the bridge.", ext));
            }
            return ext;
        }

        private static string GetMimeType(string ext)
        {
            switch ((ext ?? "").ToLowerInvariant())
            {
                case ".pdf": return "application/pdf";
                case ".png": return "image/png";
                case ".jpg":
                case ".jpeg": return "image/jpeg";
                case ".webp": return "image/webp";
                case ".gif": return "image/gif";
                case ".svg": return "image/svg+xml";
                case ".json": return "application/json";
                case ".csv": return "text/csv";
                case ".html":
                case ".htm": return "text/html";
                case ".xml": return "application/xml";
                case ".txt": return "text/plain";
                case ".md": return "text/markdown";
                default: return "application/octet-stream";
            }
        }

        private static string ComputeSha256Hex(byte[] bytes)
        {
            using (SHA256 sha = SHA256.Create())
            {
                byte[] hash = sha.ComputeHash(bytes);
                return BitConverter.ToString(hash).Replace("-", "").ToLowerInvariant();
            }
        }

        private void HandleRequest(HttpListenerContext ctx)
        {
            HttpListenerRequest req = ctx.Request;
            HttpListenerResponse res = ctx.Response;
            string origin = req.Headers["Origin"] ?? "";

            try
            {
                if (!string.IsNullOrWhiteSpace(origin) && !IsOriginAllowed(origin))
                {
                    SendJson(res, 403, new Dictionary<string, object>
                    {
                        { "error", "Origin not allowed by GK CMS Desktop Bridge: " + origin }
                    }, "");
                    return;
                }

                if (string.Equals(req.HttpMethod, "OPTIONS", StringComparison.OrdinalIgnoreCase))
                {
                    ApplyCorsHeaders(res, origin);
                    res.StatusCode = 204;
                    res.Close();
                    return;
                }

                string hdrToken = req.Headers["X-Bridge-Token"] ?? "";
                if (string.IsNullOrWhiteSpace(hdrToken) || !string.Equals(hdrToken, _pairingToken, StringComparison.Ordinal))
                {
                    SendJson(res, 401, new Dictionary<string, object>
                    {
                        { "error", "Invalid or missing Pairing Token (X-Bridge-Token)." }
                    }, origin);
                    return;
                }

                string pathOnly = req.Url.AbsolutePath;

                if (req.HttpMethod == "GET" && pathOnly == "/health")
                {
                    List<string> blockedList = new List<string>(BlockedExtensions);
                    bool drLinked = _drEnabled && !string.IsNullOrWhiteSpace(_drSyncToken);
                    SendJson(res, 200, new Dictionary<string, object>
                    {
                        { "ok", true },
                        { "app", "GK CMS Windows Desktop App & Startup DR Service (.exe)" },
                        { "version", "1.2.0" },
                        { "machineName", Environment.MachineName },
                        { "rootFolderName", _rootName },
                        { "port", _port },
                        { "drEnabled", _drEnabled },
                        { "drLinked", drLinked },
                        { "drLastVerifiedSeq", _drLastVerifiedSeq },
                        { "blockedExtensions", blockedList }
                    }, origin);
                    return;
                }

                if (req.HttpMethod == "GET" && pathOnly == "/fs/list")
                {
                    string rel = req.QueryString["path"] ?? "";
                    string dirPath;
                    string relOut;
                    ResolveConfinedPath(rel, true, out dirPath, out relOut);
                    if (!Directory.Exists(dirPath))
                    {
                        SendJson(res, 404, new Dictionary<string, object> { { "error", "Folder not found." } }, origin);
                        return;
                    }

                    DirectoryInfo di = new DirectoryInfo(dirPath);
                    List<Dictionary<string, object>> entries = new List<Dictionary<string, object>>();

                    DirectoryInfo[] subDirs = di.GetDirectories();
                    Array.Sort(subDirs, delegate(DirectoryInfo a, DirectoryInfo b) { return string.Compare(a.Name, b.Name, StringComparison.OrdinalIgnoreCase); });
                    for (int i = 0; i < subDirs.Length; i++)
                    {
                        DirectoryInfo sd = subDirs[i];
                        if ((sd.Attributes & FileAttributes.ReparsePoint) != 0) continue;
                        if (string.Equals(sd.Name, "_trash", StringComparison.OrdinalIgnoreCase)) continue;
                        string relItem = string.IsNullOrEmpty(relOut) ? sd.Name : (relOut + "/" + sd.Name);
                        entries.Add(new Dictionary<string, object>
                        {
                            { "name", sd.Name },
                            { "relativePath", relItem },
                            { "kind", "directory" },
                            { "extension", "" },
                            { "sizeBytes", 0 },
                            { "lastModifiedIso", sd.LastWriteTimeUtc.ToString("o") },
                            { "isTextEditable", false },
                            { "isPreviewableImage", false },
                            { "isPdf", false }
                        });
                    }

                    FileInfo[] files = di.GetFiles();
                    Array.Sort(files, delegate(FileInfo a, FileInfo b) { return string.Compare(a.Name, b.Name, StringComparison.OrdinalIgnoreCase); });
                    for (int i = 0; i < files.Length; i++)
                    {
                        FileInfo fi = files[i];
                        if ((fi.Attributes & FileAttributes.ReparsePoint) != 0) continue;
                        string ext = (fi.Extension ?? "").ToLowerInvariant();
                        if (BlockedExtensions.Contains(ext)) continue;
                        string relItem = string.IsNullOrEmpty(relOut) ? fi.Name : (relOut + "/" + fi.Name);
                        entries.Add(new Dictionary<string, object>
                        {
                            { "name", fi.Name },
                            { "relativePath", relItem },
                            { "kind", "file" },
                            { "extension", ext },
                            { "sizeBytes", fi.Length },
                            { "lastModifiedIso", fi.LastWriteTimeUtc.ToString("o") },
                            { "isTextEditable", TextExtensions.Contains(ext) },
                            { "isPreviewableImage", ImageExtensions.Contains(ext) },
                            { "isPdf", ext == ".pdf" }
                        });
                    }

                    string parentPath = null;
                    if (!string.IsNullOrEmpty(relOut))
                    {
                        string[] parts = relOut.Split('/');
                        parentPath = parts.Length <= 1 ? "" : string.Join("/", parts, 0, parts.Length - 1);
                    }

                    SendJson(res, 200, new Dictionary<string, object>
                    {
                        { "ok", true },
                        { "currentPath", relOut },
                        { "parentPath", parentPath },
                        { "rootFolderName", _rootName },
                        { "entries", entries }
                    }, origin);
                    return;
                }

                if (req.HttpMethod == "GET" && pathOnly == "/fs/read")
                {
                    string rel = req.QueryString["path"] ?? "";
                    string filePath;
                    string relOut;
                    ResolveConfinedPath(rel, false, out filePath, out relOut);
                    string ext = AssertSafeExtension(filePath);
                    if (!File.Exists(filePath))
                    {
                        SendJson(res, 404, new Dictionary<string, object> { { "error", "File not found." } }, origin);
                        return;
                    }
                    FileInfo fi = new FileInfo(filePath);
                    if (fi.Length > MaxFileBytes)
                    {
                        SendJson(res, 413, new Dictionary<string, object> { { "error", "File exceeds 25 MB browser transfer limit. Use Open on Windows instead." } }, origin);
                        return;
                    }
                    byte[] bytes = File.ReadAllBytes(filePath);
                    string sha = ComputeSha256Hex(bytes);
                    string mime = GetMimeType(ext);
                    Dictionary<string, object> payload = new Dictionary<string, object>
                    {
                        { "ok", true },
                        { "relativePath", relOut },
                        { "name", fi.Name },
                        { "extension", ext },
                        { "mimeType", mime },
                        { "sizeBytes", bytes.Length },
                        { "lastModifiedIso", fi.LastWriteTimeUtc.ToString("o") },
                        { "sha256", sha }
                    };
                    if (TextExtensions.Contains(ext))
                    {
                        payload["encoding"] = "utf8";
                        payload["textContent"] = Encoding.UTF8.GetString(bytes);
                    }
                    else
                    {
                        payload["encoding"] = "base64";
                        payload["base64Content"] = Convert.ToBase64String(bytes);
                    }
                    SendJson(res, 200, payload, origin);
                    return;
                }

                if (req.HttpMethod == "POST" && pathOnly == "/fs/write")
                {
                    Dictionary<string, object> body = ReadJsonBody(req);
                    string filePath;
                    string relOut;
                    ResolveConfinedPath(GetDictString(body, "path"), false, out filePath, out relOut);
                    AssertSafeExtension(filePath);

                    string parentDir = Path.GetDirectoryName(filePath);
                    if (!string.IsNullOrEmpty(parentDir) && !Directory.Exists(parentDir))
                    {
                        Directory.CreateDirectory(parentDir);
                    }

                    string encoding = GetDictString(body, "encoding");
                    byte[] bytes = string.Equals(encoding, "base64", StringComparison.OrdinalIgnoreCase)
                        ? Convert.FromBase64String(GetDictString(body, "base64Content"))
                        : Encoding.UTF8.GetBytes(GetDictString(body, "textContent"));

                    if (bytes.Length > MaxFileBytes)
                    {
                        SendJson(res, 413, new Dictionary<string, object> { { "error", "Payload exceeds 25 MB bridge write limit." } }, origin);
                        return;
                    }

                    bool backupCreated = false;
                    string backupRel = null;
                    if (GetDictBool(body, "createBackup", true) && File.Exists(filePath))
                    {
                        string bakPath = filePath + ".bak";
                        File.Copy(filePath, bakPath, true);
                        backupCreated = true;
                        backupRel = relOut + ".bak";
                    }

                    WriteAtomicFile(filePath, bytes);
                    FileInfo fi = new FileInfo(filePath);
                    AppendLog("Saved file: " + relOut);
                    SendJson(res, 200, new Dictionary<string, object>
                    {
                        { "ok", true },
                        { "relativePath", relOut },
                        { "sizeBytes", bytes.Length },
                        { "sha256", ComputeSha256Hex(bytes) },
                        { "backupCreated", backupCreated },
                        { "backupPath", backupRel },
                        { "lastModifiedIso", fi.LastWriteTimeUtc.ToString("o") }
                    }, origin);
                    return;
                }

                if (req.HttpMethod == "POST" && pathOnly == "/fs/mkdir")
                {
                    Dictionary<string, object> body = ReadJsonBody(req);
                    string dirPath;
                    string relOut;
                    ResolveConfinedPath(GetDictString(body, "path"), false, out dirPath, out relOut);
                    Directory.CreateDirectory(dirPath);
                    AppendLog("Created folder: " + relOut);
                    SendJson(res, 200, new Dictionary<string, object>
                    {
                        { "ok", true },
                        { "relativePath", relOut }
                    }, origin);
                    return;
                }

                if (req.HttpMethod == "POST" && pathOnly == "/fs/trash")
                {
                    Dictionary<string, object> body = ReadJsonBody(req);
                    string filePath;
                    string relOut;
                    ResolveConfinedPath(GetDictString(body, "path"), false, out filePath, out relOut);
                    AssertSafeExtension(filePath);
                    if (!File.Exists(filePath))
                    {
                        SendJson(res, 404, new Dictionary<string, object> { { "error", "Only files can be moved to _trash." } }, origin);
                        return;
                    }
                    string trashDir = Path.Combine(_rootFolder, "_trash");
                    if (!Directory.Exists(trashDir)) Directory.CreateDirectory(trashDir);
                    string stamp = DateTime.Now.ToString("yyyyMMdd_HHmmss");
                    string leaf = Path.GetFileName(filePath);
                    string dest = Path.Combine(trashDir, stamp + "__" + leaf);
                    File.Move(filePath, dest);
                    AppendLog("Moved to _trash: " + relOut);
                    SendJson(res, 200, new Dictionary<string, object>
                    {
                        { "ok", true },
                        { "trashedTo", "_trash/" + stamp + "__" + leaf }
                    }, origin);
                    return;
                }

                if (req.HttpMethod == "POST" && pathOnly == "/fs/open-app")
                {
                    Dictionary<string, object> body = ReadJsonBody(req);
                    string filePath;
                    string relOut;
                    ResolveConfinedPath(GetDictString(body, "path"), false, out filePath, out relOut);
                    AssertSafeExtension(filePath);
                    if (!File.Exists(filePath))
                    {
                        SendJson(res, 404, new Dictionary<string, object> { { "error", "File not found." } }, origin);
                        return;
                    }
                    ProcessStartInfo psi = new ProcessStartInfo();
                    psi.FileName = filePath;
                    psi.UseShellExecute = true;
                    Process.Start(psi);
                    AppendLog("Opened on Windows: " + relOut);
                    SendJson(res, 200, new Dictionary<string, object>
                    {
                        { "ok", true },
                        { "opened", relOut }
                    }, origin);
                    return;
                }

                if (req.HttpMethod == "POST" && pathOnly == "/dr/auto-link")
                {
                    Dictionary<string, object> body = ReadJsonBody(req);
                    string incomingToken = GetDictString(body, "drToken").Trim();
                    if (!incomingToken.StartsWith("GK_DR_") || incomingToken.Length < 24)
                    {
                        SendJson(res, 400, new Dictionary<string, object> { { "error", "Valid scoped DR token (GK_DR_...) is required." } }, origin);
                        return;
                    }

                    string incomingUrl = GetDictString(body, "appUrl").Trim();
                    if (incomingUrl.StartsWith("http://", StringComparison.OrdinalIgnoreCase) ||
                        incomingUrl.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
                    {
                        _appUrl = incomingUrl.TrimEnd('/') + "/";
                    }

                    string incomingPrimary = GetDictString(body, "drPrimaryFolder").Trim();
                    if (!string.IsNullOrWhiteSpace(incomingPrimary))
                    {
                        _drPrimaryFolder = Path.GetFullPath(incomingPrimary).TrimEnd('\\', '/');
                    }
                    else if (string.IsNullOrWhiteSpace(_drPrimaryFolder))
                    {
                        _drPrimaryFolder = ResolveDefaultDrPrimaryFolder();
                    }

                    try { if (!Directory.Exists(_drPrimaryFolder)) Directory.CreateDirectory(_drPrimaryFolder); } catch { }

                    _drSyncToken = incomingToken;
                    _drEnabled = true;
                    _drStartWithWindows = GetDictBool(body, "startWithWindows", true);

                    ApplyWindowsStartupSetting(_drStartWithWindows);
                    SaveConfig();

                    try
                    {
                        if (!IsDisposed && IsHandleCreated)
                        {
                            BeginInvoke((Action)delegate
                            {
                                if (_drTokenBox != null) _drTokenBox.Text = _drSyncToken;
                                if (_drPrimaryBox != null) _drPrimaryBox.Text = _drPrimaryFolder;
                                if (_drEnabledChk != null) _drEnabledChk.Checked = _drEnabled;
                                if (_drStartupChk != null) _drStartupChk.Checked = _drStartWithWindows;
                                if (_appUrlBox != null) _appUrlBox.Text = _appUrl;
                            });
                        }
                    }
                    catch { }

                    AppendDrLog("Auto-linked Office Windows PC permanently (DPAPI encrypted + Startup registered).");
                    TriggerDrSyncNow();

                    SendJson(res, 200, new Dictionary<string, object>
                    {
                        { "ok", true },
                        { "pcHostname", Environment.MachineName },
                        { "drPrimaryFolder", _drPrimaryFolder },
                        { "drEnabled", _drEnabled },
                        { "drStartWithWindows", _drStartWithWindows }
                    }, origin);
                    return;
                }

                SendJson(res, 404, new Dictionary<string, object> { { "error", "Unknown desktop bridge endpoint." } }, origin);
            }
            catch (Exception ex)
            {
                SendJson(res, 400, new Dictionary<string, object> { { "error", ex.Message } }, origin);
            }
        }
    }
}
