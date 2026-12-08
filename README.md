# NeoLista

Samodzielna aplikacja HTML, CSS i JavaScript do układania rankingów profili z dostarczonej bazy NeoAutystyk. Dane profili i przypisane im obrazy są dołączone lokalnie; aplikacja nie pobiera ich z internetu.

## Uruchomienie

Przeglądarki ograniczają odczyt lokalnych plików JSON otwieranych bezpośrednio przez `file://`. Uruchom prosty serwer HTTP z tego folderu:

1. Otwórz PowerShell w folderze `NeoLista`.
2. Wpisz `py -3 -m http.server 8000` (albo `python -m http.server 8000`).
3. Otwórz [http://localhost:8000](http://localhost:8000).
4. Zatrzymaj serwer skrótem `Ctrl+C`.

Nie są potrzebne Node.js, instalowanie pakietów ani połączenie z internetem. Przeglądarka musi zezwalać na JavaScript i pamięć lokalną. Kopiowanie PNG do schowka wymaga obsługi schowka obrazu przez przeglądarkę; pobieranie PNG działa niezależnie.

## Funkcje

- Tryb standardowy i tryb Gaussa, z dokładnym rozdziałem miejsc metodą największych reszt. Limity sumują się do liczby uczestników i uwzględniają zajęte miejsca po przeniesieniu profilu do kosza.
- Cztery kategorie, wyszukiwanie, filtrowanie tagami w grupach OR/AND oraz opcjonalny rok lub zakres lat. W trakcie rankingu można też dołączyć nowe profile pasujące do filtrów.
- Poziomy od 3 do 12: zmiana nazw i kolorów, kolejności, dodawanie i usuwanie z wyborem miejsca dla zawartości.
- Przypisywanie i przenoszenie profili przez przeciąganie wskaźnikiem lub dotykiem, a także przez wybór poziomu po kliknięciu profilu.
- Kosz, przywracanie i trwałe usuwanie profili z bieżącego rankingu.
- Statystyki ocenionych tagów z wyraźnym uwzględnieniem nakładania się kategorii.
- Podgląd, pobieranie i kopiowanie osobno skomponowanego obrazu PNG w formatach 16:9, 1:1, 4:5, 9:16 oraz QHD.
- Automatyczny zapis w przeglądarce, osobne wersje rankingów oraz import i eksport kopii JSON.
- Ciemny i jasny motyw oraz układ dostosowany do telefonu, tabletu i komputera.

## Dane i zgodność

Źródłem jest katalog `data/political_profiles` z projektu NeoAutystyk oraz jego `manifest.json`; zachowano oryginalne rekordy i dodatkowe pola, w tym tagi, opisy, metadane, infoboksy, historię i daty. Użyto wspólnego katalogu tagów `js/shared/tag-catalog.js` oraz logiki dat `js/shared/profile-life.js`. Baza zawiera 437 rekordów: 289 figur, 120 ideologii, 27 partii i 1 profil użytkownika. Dołączono 437 plików obrazów wskazanych przez te rekordy.

Ranking i statystyki odzwierciedlają wyłącznie wybory użytkownika w tej aplikacji. Tag pojawiający się przy kilku profilach jest liczony dla każdego z nich; dlatego kategorie tagów mogą się nakładać. Zapisy przeglądarki znajdują się na tym urządzeniu i nie synchronizują się automatycznie.

## Weryfikacja

Uruchom w tym folderze `node tests/run-tests.mjs`, aby sprawdzić limity Gaussa, filtrowanie, statystyki, zapis, kompozycję eksportu, powiązania interfejsu oraz kompletność rekordów i obrazów. Do zwykłego korzystania z aplikacji Node.js nie jest potrzebny.
