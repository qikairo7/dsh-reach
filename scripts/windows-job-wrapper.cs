using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

namespace DshReachJobWrapper
{
    internal static class Program
    {
        private const uint JobObjectInfoClassExtendedLimitInformation = 9;
        private const uint JobObjectLimitKillOnJobClose = 0x2000;
        private const uint StartfUseStdHandles = 0x100;
        private const uint CreateNoWindow = 0x08000000;
        private const uint Infinite = 0xFFFFFFFF;
        private const int StdInputHandle = -10;
        private const int StdOutputHandle = -11;
        private const int StdErrorHandle = -12;
        private const uint CtrlCEvent = 0;
        private const uint CtrlBreakEvent = 1;

        [UnmanagedFunctionPointer(CallingConvention.StdCall)]
        private delegate bool ConsoleCtrlHandler(uint controlType);

        private static readonly ConsoleCtrlHandler IgnoreConsoleInterrupt = HandleConsoleControl;

        [StructLayout(LayoutKind.Sequential)]
        private struct JobObjectBasicLimitInformation
        {
            public long PerProcessUserTimeLimit;
            public long PerJobUserTimeLimit;
            public uint LimitFlags;
            public UIntPtr MinimumWorkingSetSize;
            public UIntPtr MaximumWorkingSetSize;
            public uint ActiveProcessLimit;
            public UIntPtr Affinity;
            public uint PriorityClass;
            public uint SchedulingClass;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct IoCounters
        {
            public ulong ReadOperationCount;
            public ulong WriteOperationCount;
            public ulong OtherOperationCount;
            public ulong ReadTransferCount;
            public ulong WriteTransferCount;
            public ulong OtherTransferCount;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct JobObjectExtendedLimitInformation
        {
            public JobObjectBasicLimitInformation BasicLimitInformation;
            public IoCounters IoInfo;
            public UIntPtr ProcessMemoryLimit;
            public UIntPtr JobMemoryLimit;
            public UIntPtr PeakProcessMemoryUsed;
            public UIntPtr PeakJobMemoryUsed;
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct StartupInfo
        {
            public int cb;
            public string lpReserved;
            public string lpDesktop;
            public string lpTitle;
            public int dwX;
            public int dwY;
            public int dwXSize;
            public int dwYSize;
            public int dwXCountChars;
            public int dwYCountChars;
            public int dwFillAttribute;
            public uint dwFlags;
            public short wShowWindow;
            public short cbReserved2;
            public IntPtr lpReserved2;
            public IntPtr hStdInput;
            public IntPtr hStdOutput;
            public IntPtr hStdError;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct ProcessInformation
        {
            public IntPtr hProcess;
            public IntPtr hThread;
            public uint dwProcessId;
            public uint dwThreadId;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr CreateJobObjectW(IntPtr attributes, string name);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool SetInformationJobObject(IntPtr job, uint infoClass, ref JobObjectExtendedLimitInformation info, uint length);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

        [DllImport("kernel32.dll")]
        private static extern IntPtr GetCurrentProcess();

        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern bool CreateProcessW(IntPtr applicationName, StringBuilder commandLine, IntPtr processAttributes, IntPtr threadAttributes, bool inheritHandles, uint creationFlags, IntPtr environment, string currentDirectory, ref StartupInfo startupInfo, out ProcessInformation processInformation);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool GetExitCodeProcess(IntPtr process, out uint exitCode);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool CloseHandle(IntPtr handle);

        [DllImport("kernel32.dll")]
        private static extern IntPtr GetStdHandle(int standardHandle);

        [DllImport("kernel32.dll")]
        private static extern IntPtr GetConsoleWindow();

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool SetConsoleCtrlHandler(ConsoleCtrlHandler handler, bool add);

        [DllImport("shell32.dll", SetLastError = true)]
        private static extern IntPtr CommandLineToArgvW([MarshalAs(UnmanagedType.LPWStr)] string commandLine, out int argumentCount);

        [DllImport("kernel32.dll")]
        private static extern IntPtr LocalFree(IntPtr memory);

        [DllImport("kernel32.dll")]
        private static extern IntPtr GetCommandLineW();

        private static bool HandleConsoleControl(uint controlType)
        {
            return controlType == CtrlCEvent || controlType == CtrlBreakEvent;
        }

        private static string QuoteArgument(string value)
        {
            StringBuilder result = new StringBuilder();
            result.Append('"');
            int slashes = 0;
            foreach (char character in value)
            {
                if (character == '\\')
                {
                    slashes++;
                    continue;
                }
                if (character == '"')
                {
                    result.Append('\\', slashes * 2 + 1);
                    result.Append('"');
                    slashes = 0;
                    continue;
                }
                result.Append('\\', slashes);
                slashes = 0;
                result.Append(character);
            }
            result.Append('\\', slashes * 2);
            result.Append('"');
            return result.ToString();
        }

        private static string[] Arguments()
        {
            int count;
            IntPtr block = CommandLineToArgvW(Marshal.PtrToStringUni(GetCommandLineW()), out count);
            if (block == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error(), "CommandLineToArgvW");
            try
            {
                string[] values = new string[count];
                for (int index = 0; index < count; index++)
                {
                    IntPtr pointer = Marshal.ReadIntPtr(block, index * IntPtr.Size);
                    values[index] = Marshal.PtrToStringUni(pointer);
                }
                return values;
            }
            finally
            {
                LocalFree(block);
            }
        }

        private static int Run()
        {
            string[] args = Arguments();
            if (args.Length < 2 || args[1].Length == 0)
            {
                Console.Error.WriteLine("Usage: job-wrapper.exe <executable> [arguments...]");
                return 125;
            }
            SetConsoleCtrlHandler(IgnoreConsoleInterrupt, true);
            IntPtr job = CreateJobObjectW(IntPtr.Zero, null);
            if (job == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error(), "CreateJobObjectW");
            JobObjectExtendedLimitInformation limits = new JobObjectExtendedLimitInformation();
            limits.BasicLimitInformation.LimitFlags = JobObjectLimitKillOnJobClose;
            if (!SetInformationJobObject(job, JobObjectInfoClassExtendedLimitInformation, ref limits, (uint)Marshal.SizeOf(typeof(JobObjectExtendedLimitInformation))))
            {
                throw new Win32Exception(Marshal.GetLastWin32Error(), "SetInformationJobObject");
            }
            if (!AssignProcessToJobObject(job, GetCurrentProcess()))
            {
                throw new Win32Exception(Marshal.GetLastWin32Error(), "AssignProcessToJobObject");
            }
            StringBuilder commandLine = new StringBuilder();
            for (int index = 1; index < args.Length; index++)
            {
                if (index > 1) commandLine.Append(' ');
                commandLine.Append(QuoteArgument(args[index]));
            }
            StartupInfo startup = new StartupInfo();
            startup.cb = Marshal.SizeOf(typeof(StartupInfo));
            startup.dwFlags = StartfUseStdHandles;
            startup.hStdInput = GetStdHandle(StdInputHandle);
            startup.hStdOutput = GetStdHandle(StdOutputHandle);
            startup.hStdError = GetStdHandle(StdErrorHandle);
            uint creationFlags = GetConsoleWindow() == IntPtr.Zero ? CreateNoWindow : 0;
            ProcessInformation process;
            if (!CreateProcessW(IntPtr.Zero, commandLine, IntPtr.Zero, IntPtr.Zero, true, creationFlags, IntPtr.Zero, null, ref startup, out process))
            {
                throw new Win32Exception(Marshal.GetLastWin32Error(), "CreateProcessW");
            }
            CloseHandle(process.hThread);
            try
            {
                uint wait = WaitForSingleObject(process.hProcess, Infinite);
                if (wait != 0) throw new Win32Exception(Marshal.GetLastWin32Error(), "WaitForSingleObject");
                uint exitCode;
                if (!GetExitCodeProcess(process.hProcess, out exitCode)) throw new Win32Exception(Marshal.GetLastWin32Error(), "GetExitCodeProcess");
                return unchecked((int)exitCode);
            }
            finally
            {
                CloseHandle(process.hProcess);
            }
        }

        private static int Main()
        {
            try
            {
                return Run();
            }
            catch (Exception error)
            {
                Console.Error.WriteLine("job-wrapper: " + error.Message);
                return 125;
            }
        }
    }
}