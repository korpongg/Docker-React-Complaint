
const { sequelize } = require("../config/dbConn");
const { QueryTypes } = require("sequelize");

const DB_NAME = process.env.DB_NAME;

const FACTION_OPTIONS = [
  { id: 0, name: "แพทย์" },
  { id: 1, name: "ฝ่ายแพทย์" },
  { id: 2, name: "งานพยาบาล" },
  { id: 3, name: "ฝ่ายบริหาร" },
  { id: 4, name: "ฝ่ายปฏิบัติการ" },
];

const toNumber = (value) => {
  if (value === null || value === undefined) return 0;

  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
};


const isValidDate = (value) => {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value)
  ) {
    return false;
  }

  const [year, month, day] = value.split("-").map(Number);

  const date = new Date(Date.UTC(year, month - 1, day));

  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
};

const getRiskDashboard = async (req, res) => {
  try {
    // ==================================================
    // 1. ตรวจสอบฐานข้อมูล
    // ==================================================

    if (!DB_NAME || !/^[a-zA-Z0-9_]+$/.test(DB_NAME)) {
      throw new Error("DB_NAME ไม่ถูกต้องหรือไม่ได้ตั้งค่า");
    }

    const db = `[${DB_NAME}]`;

    // ==================================================
    // 2. อ่านข้อมูลผู้ใช้งาน
    // ==================================================

    let userData;

    try {
      const rawUserData = req.headers["x-user-data"];

      if (!rawUserData) {
        return res.status(401).json({
          success: false,
          message: "ไม่พบข้อมูลผู้ใช้งาน กรุณาเข้าสู่ระบบใหม่",
        });
      }

      userData = JSON.parse(
        decodeURIComponent(String(rawUserData))
      );
    } catch (error) {
      return res.status(401).json({
        success: false,
        message: "ข้อมูลผู้ใช้งานไม่ถูกต้อง",
      });
    }

    const accessLevel = Number(userData.level);
    const userDepID = Number(userData.DepID);
    const userAffID = Number(userData.AffID);

    if (![1, 2, 3].includes(accessLevel)) {
      return res.status(403).json({
        success: false,
        message: "ไม่พบระดับสิทธิ์การเข้าถึงข้อมูล",
      });
    }

    if (
      accessLevel === 1 &&
      (!Number.isSafeInteger(userDepID) || userDepID <= 0)
    ) {
      return res.status(403).json({
        success: false,
        message: "ไม่พบข้อมูลแผนกของผู้ใช้งาน",
      });
    }

    if (
      accessLevel === 2 &&
      (!Number.isSafeInteger(userAffID) || userAffID <= 0)
    ) {
      return res.status(403).json({
        success: false,
        message: "ไม่พบข้อมูลสังกัดของผู้ใช้งาน",
      });
    }

    // ==================================================
    // 3. อ่านตัวกรองวันที่
    // ==================================================

    const startDate = req.query.startDate;
    const endDate = req.query.endDate;

    if (!isValidDate(startDate) || !isValidDate(endDate)) {
      return res.status(400).json({
        success: false,
        message: "กรุณาระบุวันที่เริ่มต้นและวันที่สิ้นสุดให้ถูกต้อง",
      });
    }

    if (startDate > endDate) {
      return res.status(400).json({
        success: false,
        message: "วันที่เริ่มต้นต้องไม่มากกว่าวันที่สิ้นสุด",
      });
    }

    // ==================================================
    // 4. อ่านตัวกรองสังกัด / แผนก
    // ==================================================

    const factionId =
      req.query.factionId !== undefined &&
      req.query.factionId !== ""
        ? Number(req.query.factionId)
        : null;

    const departmentId =
      req.query.departmentId !== undefined &&
      req.query.departmentId !== ""
        ? Number(req.query.departmentId)
        : null;

    if (
      factionId !== null &&
      (
        !Number.isInteger(factionId) ||
        !FACTION_OPTIONS.some((item) => item.id === factionId)
      )
    ) {
      return res.status(400).json({
        success: false,
        message: "สังกัดไม่ถูกต้อง",
      });
    }

    if (
      departmentId !== null &&
      (
        !Number.isSafeInteger(departmentId) ||
        departmentId <= 0
      )
    ) {
      return res.status(400).json({
        success: false,
        message: "รหัสแผนกไม่ถูกต้อง",
      });
    }

    // ==================================================
    // 5. เตรียม Replacements
    // ==================================================

    const filterReplacements = {
      startDate,
      endDate,
    };

    if (factionId !== null) {
      filterReplacements.factionId = factionId;
    }

    if (departmentId !== null) {
      filterReplacements.departmentId = departmentId;
    }

    if (accessLevel === 1) {
      filterReplacements.userDepID = userDepID;
    }

    if (accessLevel === 2) {
      filterReplacements.userAffID = userAffID;
    }

    // ==================================================
    // 6. ตัวกรองสังกัด / แผนกที่เลือก
    // ==================================================

    let personFilter = "";

    if (factionId !== null) {
      personFilter += `
        AND TRY_CONVERT(INT, pc.faction) = :factionId
      `;
    }

    if (departmentId !== null) {
      personFilter += `
        AND TRY_CONVERT(INT, pc.department) = :departmentId
      `;
    }

    const hasPersonFilter =
      factionId !== null || departmentId !== null;

    const personFilterCondition = hasPersonFilter
      ? `
        AND EXISTS (
          SELECT 1
          FROM ${db}.dbo.person_complaint AS pc
          WHERE pc.reportid = c.reportid
          ${personFilter}
        )
      `
      : "";

    // ==================================================
    // 7. ตัวกรองสิทธิ์การเข้าถึงข้อมูล
    //
    // Level 1 = แผนกตัวเอง
    // Level 2 = ทุกแผนกในสังกัดตัวเอง
    // Level 3 = ทุกข้อมูล
    //
    // ใช้ Complaints.deptrelate
    // เชื่อมกับ department.id และ department.relateid
    // ==================================================

    let accessScope = "1 = 1";

    if (accessLevel === 1) {
      accessScope = `
        dFilter.id = :userDepID
      `;
    } else if (accessLevel === 2) {
      accessScope = `
        dFilter.relateid = :userAffID
      `;
    }


let permissionFilter = "";

if (accessLevel !== 3) {
  permissionFilter = `
    AND EXISTS (
      SELECT 1
      FROM ${db}.dbo.RiskManagement AS rmFilter
      CROSS APPLY OPENJSON(
        CASE
          WHEN ISJSON(rmFilter.deptrelate) = 1
          THEN rmFilter.deptrelate
          ELSE '[]'
        END
      ) AS depJson
      INNER JOIN ${db}.dbo.department AS dFilter
        ON dFilter.id = TRY_CONVERT(INT, depJson.value)
      WHERE
        rmFilter.reportid = c.reportid
        AND ${accessScope}
    )
  `;
}


    // ==================================================
    // 8. ตัวกรองวันที่
    //
    // ใช้วันที่เริ่มต้นแบบรวมวันแรก
    // และวันที่สิ้นสุดแบบรวมวันสุดท้าย
    // ==================================================

    const dateFilter = `
      c.[date] >= TRY_CONVERT(DATE, :startDate)
      AND c.[date] < DATEADD(
        DAY,
        1,
        TRY_CONVERT(DATE, :endDate)
      )
    `;

    // ==================================================
    // 9. เงื่อนไขกลาง ใช้ร่วมกันทุก Query
    // ==================================================

const baseWhere = `
  ISNULL(CONVERT(VARCHAR(20), c.formstatus), '') <> '3'

  AND c.deleteAt IS NULL

  AND ${dateFilter}

  ${permissionFilter}

  ${personFilterCondition}
`;

    // ==================================================
    // 10. KPI / OVERVIEW
    // ==================================================

    const overviewRows = await sequelize.query(
      `
        SELECT
          COUNT(*) AS total,

          SUM(
            CASE
              WHEN CONVERT(VARCHAR(20), c.status) = '0'
              THEN 1 ELSE 0
            END
          ) AS notComplaint,

          SUM(
            CASE
              WHEN ISNULL(CONVERT(VARCHAR(20), c.status), '') <> '0'
                AND (
                  c.risk IS NULL
                  OR TRY_CONVERT(INT, c.risk) NOT IN (1, 2, 3, 4)
                )
              THEN 1 ELSE 0
            END
          ) AS pending,

          SUM(
            CASE
              WHEN ISNULL(CONVERT(VARCHAR(20), c.status), '') <> '0'
                AND TRY_CONVERT(INT, c.risk) = 1
              THEN 1 ELSE 0
            END
          ) AS waitingResponse,

          SUM(
            CASE
              WHEN ISNULL(CONVERT(VARCHAR(20), c.status), '') <> '0'
                AND TRY_CONVERT(INT, c.risk) = 2
              THEN 1 ELSE 0
            END
          ) AS responded,

          SUM(
            CASE
              WHEN ISNULL(CONVERT(VARCHAR(20), c.status), '') <> '0'
                AND TRY_CONVERT(INT, c.risk) = 3
              THEN 1 ELSE 0
            END
          ) AS analyzed,

          SUM(
            CASE
              WHEN ISNULL(CONVERT(VARCHAR(20), c.status), '') <> '0'
                AND TRY_CONVERT(INT, c.risk) = 4
              THEN 1 ELSE 0
            END
          ) AS completed

        FROM ${db}.dbo.Complaints AS c

        WHERE ${baseWhere}
      `,
      {
        replacements: filterReplacements,
        type: QueryTypes.SELECT,
      }
    );

    const overviewRow = overviewRows[0] || {};

    const overview = {
      total: toNumber(overviewRow.total),
      notComplaint: toNumber(overviewRow.notComplaint),
      pending: toNumber(overviewRow.pending),
      waitingResponse: toNumber(overviewRow.waitingResponse),
      responded: toNumber(overviewRow.responded),
      analyzed: toNumber(overviewRow.analyzed),
      completed: toNumber(overviewRow.completed),
    };

    overview.processing =
      overview.pending +
      overview.waitingResponse +
      overview.responded +
      overview.analyzed;

    // ==================================================
    // 11. แนวโน้มรายเดือน
    // ==================================================

    const monthlyRows = await sequelize.query(
      `
        SELECT
          DATEFROMPARTS(
            YEAR(c.[date]),
            MONTH(c.[date]),
            1
          ) AS monthDate,

          COUNT_BIG(*) AS total

        FROM ${db}.dbo.Complaints AS c

        WHERE ${baseWhere}

        GROUP BY
          YEAR(c.[date]),
          MONTH(c.[date])

        ORDER BY
          YEAR(c.[date]),
          MONTH(c.[date])
      `,
      {
        replacements: filterReplacements,
        type: QueryTypes.SELECT,
      }
    );

    const monthlyMap = new Map(
      monthlyRows.map((row) => {
        const date = new Date(row.monthDate);

        const key = [
          date.getFullYear(),
          String(date.getMonth() + 1).padStart(2, "0"),
        ].join("-");

        return [key, toNumber(row.total)];
      })
    );

    const monthlyTrend = [];

    const start = new Date(`${startDate}T00:00:00`);
    const end = new Date(`${endDate}T00:00:00`);

    const currentMonth = new Date(
      start.getFullYear(),
      start.getMonth(),
      1
    );

    const lastMonth = new Date(
      end.getFullYear(),
      end.getMonth(),
      1
    );

    while (currentMonth <= lastMonth) {
      const year = currentMonth.getFullYear();
      const month = String(currentMonth.getMonth() + 1).padStart(2, "0");
      const key = `${year}-${month}`;

      monthlyTrend.push({
        month: key,
        label: currentMonth.toLocaleDateString("th-TH", {
          month: "short",
          year: "2-digit",
        }),
        total: monthlyMap.get(key) || 0,
      });

      currentMonth.setMonth(currentMonth.getMonth() + 1);
    }

    // ==================================================
    // 12. สรุปสถานะ
    // ==================================================

    const statusBreakdown = [
      {
        key: "pending",
        label: "ข้อร้องเรียนใหม่",
        count: overview.pending,
      },
      {
        key: "waitingResponse",
        label: "รอตอบกลับ",
        count: overview.waitingResponse,
      },
      {
        key: "responded",
        label: "ตอบกลับแล้ว",
        count: overview.responded,
      },
      {
        key: "analyzed",
        label: "วิเคราะห์แล้ว",
        count: overview.analyzed,
      },
      {
        key: "completed",
        label: "เสร็จสิ้น",
        count: overview.completed,
      },
      {
        key: "notComplaint",
        label: "ไม่ใช่ข้อร้องเรียน",
        count: overview.notComplaint,
      },
    ];

    // ==================================================
    // 13. ประเภทข้อมูล
    // ==================================================

    const severityBreakdown = await sequelize.query(
      `
        SELECT
          ISNULL(
            NULLIF(LTRIM(RTRIM(c.suggestion)), ''),
            N'ไม่ระบุ'
          ) AS label,

          COUNT_BIG(*) AS count

        FROM ${db}.dbo.Complaints AS c

        WHERE ${baseWhere}

        GROUP BY
          ISNULL(
            NULLIF(LTRIM(RTRIM(c.suggestion)), ''),
            N'ไม่ระบุ'
          )

        ORDER BY COUNT_BIG(*) DESC
      `,
      {
        replacements: filterReplacements,
        type: QueryTypes.SELECT,
      }
    );

    // ==================================================
    // 14. ระดับความเสี่ยงทั่วไป
    // ==================================================

    const generalRiskBreakdown = await sequelize.query(
      `
        SELECT
          ISNULL(
            NULLIF(LTRIM(RTRIM(c.generalRiskLevel)), ''),
            N'ไม่ระบุ'
          ) AS label,

          COUNT_BIG(*) AS count

        FROM ${db}.dbo.Complaints AS c

        WHERE ${baseWhere}

        GROUP BY
          ISNULL(
            NULLIF(LTRIM(RTRIM(c.generalRiskLevel)), ''),
            N'ไม่ระบุ'
          )

        ORDER BY COUNT_BIG(*) DESC
      `,
      {
        replacements: filterReplacements,
        type: QueryTypes.SELECT,
      }
    );

    // ==================================================
    // 15. สรุปตามแผนกและสังกัด
    // ==================================================

    const departmentBreakdown = await sequelize.query(
      `
        SELECT TOP 10
          d.id AS departmentId,

          COALESCE(
            d.name,
            N'ไม่ระบุแผนก'
          ) AS department,

          TRY_CONVERT(INT, pc.faction) AS factionId,

          CASE TRY_CONVERT(INT, pc.faction)
            WHEN 0 THEN N'แพทย์'
            WHEN 1 THEN N'ฝ่ายแพทย์'
            WHEN 2 THEN N'งานพยาบาล'
            WHEN 3 THEN N'ฝ่ายบริหาร'
            WHEN 4 THEN N'ฝ่ายปฏิบัติการ'
            ELSE N'ไม่ระบุสังกัด'
          END AS faction,

          COUNT(DISTINCT c.reportid) AS count

        FROM ${db}.dbo.Complaints AS c

        INNER JOIN ${db}.dbo.person_complaint AS pc
          ON pc.reportid = c.reportid

        LEFT JOIN ${db}.dbo.department AS d
          ON d.id = TRY_CONVERT(INT, pc.department)

        WHERE ${baseWhere}

        GROUP BY
          d.id,
          d.name,
          TRY_CONVERT(INT, pc.faction)

        ORDER BY
          COUNT(DISTINCT c.reportid) DESC
      `,
      {
        replacements: filterReplacements,
        type: QueryTypes.SELECT,
      }
    );

    // ==================================================
    // 16. รายการติดตาม
    // ==================================================

    const followUpRows = await sequelize.query(
      `
        SELECT TOP 20
          c.reportid,
          rm.responseDueDate AS dueDate,
          c.risk,
          c.status,

          CASE
            WHEN rm.responseDueDate < GETDATE()
            THEN 1
            ELSE 0
          END AS overdue,

          STUFF((
            SELECT
              N', ' + d2.name

            FROM OPENJSON(
              CASE
              WHEN ISJSON(rm.deptrelate) = 1
THEN rm.deptrelate
                ELSE '[]'
              END
            ) AS depJson2

            INNER JOIN ${db}.dbo.department AS d2
              ON d2.id = TRY_CONVERT(INT, depJson2.value)

            FOR XML PATH(''), TYPE
          ).value('.', 'NVARCHAR(MAX)'), 1, 2, N'') AS department

        FROM ${db}.dbo.Complaints AS c

        INNER JOIN ${db}.dbo.RiskManagement AS rm
          ON rm.reportid = c.reportid

        WHERE ${baseWhere}

          AND (
            c.status IS NULL
            OR TRY_CONVERT(INT, c.status) <> 0
          )

          AND rm.responseDueDate IS NOT NULL

          AND (
            c.risk IS NULL
            OR TRY_CONVERT(INT, c.risk) IN (1, 2, 3)
          )

        ORDER BY
          CASE
            WHEN rm.responseDueDate < GETDATE()
            THEN 0
            ELSE 1
          END,
          rm.responseDueDate ASC
      `,
      {
        replacements: filterReplacements,
        type: QueryTypes.SELECT,
      }
    );

    const statusLabels = {
      null: "ข้อร้องเรียนใหม่",
      1: "รอตอบกลับ",
      2: "ตอบกลับแล้ว",
      3: "วิเคราะห์แล้ว",
      4: "เสร็จสิ้น",
    };

    const followUpItems = followUpRows.map((row) => ({
      reportid: row.reportid,
      dueDate: row.dueDate,
      overdue: Boolean(row.overdue),
      department: row.department || "ไม่ระบุแผนก",
      statusLabel:
        statusLabels[
          row.risk === null || row.risk === undefined
            ? "null"
            : String(row.risk)
        ] || "ไม่ระบุสถานะ",
    }));

    // ==================================================
    // 17. Dropdown สังกัด
    // ==================================================

    const factions = FACTION_OPTIONS;

    // ==================================================
    // 18. Dropdown แผนก
    // จำกัดตัวเลือกตามสิทธิ์ผู้ใช้งาน
    // ==================================================

    let departmentAccessFilter = "1 = 1";

    if (accessLevel === 1) {
      departmentAccessFilter = `
        d.id = :userDepID
      `;
    } else if (accessLevel === 2) {
      departmentAccessFilter = `
        d.relateid = :userAffID
      `;
    }

    let departmentOptionsFilter = "";

    if (factionId !== null) {
      departmentOptionsFilter += `
        AND TRY_CONVERT(INT, pc.faction) = :factionId
      `;
    }

    if (departmentId !== null) {
      departmentOptionsFilter += `
        AND TRY_CONVERT(INT, pc.department) = :departmentId
      `;
    }

    const departments = await sequelize.query(
      `
        SELECT DISTINCT
          d.id,
          d.name

        FROM ${db}.dbo.department AS d

        WHERE
          ${departmentAccessFilter}

          AND EXISTS (
            SELECT 1

            FROM ${db}.dbo.person_complaint AS pc

            WHERE TRY_CONVERT(INT, pc.department) = d.id

            ${departmentOptionsFilter}
          )

        ORDER BY d.name
      `,
      {
        replacements: filterReplacements,
        type: QueryTypes.SELECT,
      }
    );

    // ==================================================
    // 19. Statistics
    // ==================================================

    const statistics = {
      total: overview.total,
      processing: overview.processing,
      completed: overview.completed,
      avgCloseDays: null,
    };

    // ==================================================
    // 20. ส่ง Response
    // ==================================================

    return res.json({
      success: true,

      filters: {
        startDate,
        endDate,
        factionId,
        departmentId,
      },

      factions,
      departments,
      overview,
      statistics,
      status: statusBreakdown,
      monthlyTrend,
      severityBreakdown,
      generalRiskBreakdown,
      departmentBreakdown,
      followUpItems,
    });
  } catch (error) {
    console.error("Risk Dashboard error:", error);

    const sqlErrors =
      error?.parent?.errors ||
      error?.original?.errors ||
      [];

    if (sqlErrors.length > 0) {
      console.error(
        "Risk Dashboard SQL details:",
        sqlErrors.map((item) => ({
          message: item.message,
          number: item.number,
          lineNumber: item.lineNumber,
          state: item.state,
        }))
      );
    }

    return res.status(500).json({
      success: false,
      message: "ไม่สามารถโหลดข้อมูล Dashboard ได้",
      detail: error.message,
    });
  }
};

module.exports = { getRiskDashboard };
