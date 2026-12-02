<?php
// Prüft die Auslosung: niemand zieht sich selbst, keine gegenseitigen Paare, ein einziger Kreis.
declare(strict_types=1);
define('WICHTEL', true);
require __DIR__ . '/../web/wichtel-app/wichtel.php';

function fail(string $msg): never { fwrite(STDERR, $msg . "\n"); exit(1); }

for ($n = 3; $n <= 30; $n++) {
    $ids = range(1, $n);
    for ($run = 0; $run < 40; $run++) {
        $map = draw_circle($ids);
        if (count($map) !== $n) fail("n=$n: falsche Anzahl");
        $giftees = array_values($map);
        sort($giftees);
        if ($giftees !== $ids) fail("n=$n: nicht jede Person genau einmal beschenkt");
        foreach ($map as $giver => $giftee) {
            if ($giver === $giftee) fail("n=$n: jemand beschenkt sich selbst");
            if ($map[$giftee] === $giver) fail("n=$n: gegenseitiges Paar");
        }
        $seen = [];
        $cur = $ids[0];
        while (!isset($seen[$cur])) { $seen[$cur] = true; $cur = $map[$cur]; }
        if (count($seen) !== $n) fail("n=$n: kein einziger Kreis");
    }
}
try { draw_circle([1, 2]); fail('2 Kinder sollten nicht gehen'); } catch (HttpError $e) { /* gut */ }

// Mehrere Runden nacheinander: Kein Kind bekommt ein Kind, das es schon einmal hatte.
foreach ([5, 8, 12, 24, 30] as $n) {
    for ($run = 0; $run < 6; $run++) {
        $ids = range(1, $n);
        $had = [];
        $rounds = (int) floor($n / 2); // so viele Runden müssen sicher möglich sein
        for ($r = 1; $r <= $rounds; $r++) {
            $map = draw_circle($ids, $had);
            if (count($map) !== $n) fail("n=$n Runde $r: falsche Anzahl");
            $giftees = array_values($map);
            sort($giftees);
            if ($giftees !== $ids) fail("n=$n Runde $r: nicht jede Person genau einmal beschenkt");
            foreach ($map as $giver => $giftee) {
                if ($giver === $giftee) fail("n=$n Runde $r: jemand beschenkt sich selbst");
                if (!empty($had[$giver][$giftee])) fail("n=$n Runde $r: $giver bekommt $giftee zum zweiten Mal");
                $had[$giver][$giftee] = true;
            }
            // solange genug Auswahl da ist, bleibt es ein einziger Kreis (keine gegenseitigen Paare)
            if ($r <= $rounds - 1) {
                $seen = [];
                $cur = $ids[0];
                while (!isset($seen[$cur])) { $seen[$cur] = true; $cur = $map[$cur]; }
                if (count($seen) !== $n) fail("n=$n Runde $r: kein einziger Kreis");
            }
        }
    }
}

// 4 Kinder: 3 Runden ohne Wiederholung sind möglich (die dritte nur noch mit gegenseitigen Paaren), eine vierte nicht.
for ($run = 0; $run < 20; $run++) {
    $ids = [11, 12, 13, 14];
    $had = [];
    for ($r = 1; $r <= 3; $r++) {
        $map = draw_circle($ids, $had);
        foreach ($map as $giver => $giftee) {
            if ($giver === $giftee || !empty($had[$giver][$giftee])) fail("4 Kinder Runde $r: Wiederholung");
            $had[$giver][$giftee] = true;
        }
    }
    try { draw_circle($ids, $had); fail('4 Kinder: eine vierte Runde dürfte es nicht geben'); } catch (HttpError $e) { if ($e->status !== 409) fail('falscher Status'); }
}

// Die Merkliste wird aus dem Verlauf der Runde gelesen (IDs stehen dort als Text)
$round = ['history' => [['pairs' => ['1' => 2, '2' => 3]], ['pairs' => ['1' => 3]]]];
if (previous_pairs($round) !== [1 => [2 => true, 3 => true], 2 => [3 => true]]) fail('previous_pairs');
if (round_number($round) !== 3 || round_number([]) !== 1) fail('round_number');
foreach ([0, 1, 3, 10, 25, 60] as $n) {
    $t = parade_timing($n)['total'];
    if ($t < 1500 || $t >= 60000) fail("Parade n=$n total=$t");
}
if (clean_text("  Hallo\x07  Welt  ", 30) !== 'Hallo Welt') fail('clean_text einzeilig');
if (clean_text("a\r\n\r\n\r\n\r\nb  ", 30, true) !== "a\n\nb") fail('clean_text mehrzeilig');
if (find_duplicate(['Lena', 'max', 'Max']) !== 'Max') fail('find_duplicate');
if (parse_names("Lena\n Max ,Şeyma;;") !== ['Lena', 'Max', 'Şeyma']) fail('parse_names');
echo "ok\n";
